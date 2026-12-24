const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { randomInt } = require('crypto');
const prisma = require('../config/prisma');
const { serializeUser, serializeBusiness } = require('../utils/serializers');

const generateToken = (payload) => {
  const secret = process.env.JWT_SECRET || 'stokflow-super-secret-production-key-2026';
  const expiresIn = process.env.JWT_EXPIRES_IN || '7d';
  return jwt.sign(payload, secret, { expiresIn });
};

const register = async (req, res, next) => {
  try {
    const {
      name,
      email,
      phone,
      password,
      business_name,
      business_code,
      business_type,
      address,
    } = req.body;

    const normalizedCode = business_code.trim().toUpperCase();
    const cleanEmail = email && email.trim() !== '' ? email.trim().toLowerCase() : null;
    const cleanPhone = phone && phone.trim() !== '' ? phone.trim() : null;

    // 1. Cek duplikasi kode bisnis
    const existingBusiness = await prisma.business.findUnique({
      where: { code: normalizedCode },
    });

    if (existingBusiness) {
      return res.status(409).json({
        success: false,
        message: `Kode toko/bisnis '${normalizedCode}' sudah digunakan. Silakan gunakan kode lain.`,
        errors: ['business_code must be unique'],
      });
    }

    // 2. Cek duplikasi email jika diisi
    if (cleanEmail) {
      const existingEmail = await prisma.user.findUnique({
        where: { email: cleanEmail },
      });
      if (existingEmail) {
        return res.status(409).json({
          success: false,
          message: 'Email sudah terdaftar. Silakan login atau gunakan email lain.',
          errors: ['Email already exists'],
        });
      }
    }

    // 3. Cek duplikasi phone jika diisi
    if (cleanPhone) {
      const existingPhone = await prisma.user.findUnique({
        where: { phone: cleanPhone },
      });
      if (existingPhone) {
        return res.status(409).json({
          success: false,
          message: 'Nomor HP sudah terdaftar. Silakan login atau gunakan nomor lain.',
          errors: ['Phone already exists'],
        });
      }
    }

    // 4. Hash password
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);

    // 5. Jalankan transaksi atomik Prisma
    const result = await prisma.$transaction(async (tx) => {
      const business = await tx.business.create({
        data: {
          code: normalizedCode,
          name: business_name.trim(),
          businessType: business_type ? business_type.trim() : null,
          address: address ? address.trim() : null,
          status: 'ACTIVE',
        },
      });

      const user = await tx.user.create({
        data: {
          businessId: business.id,
          name: name.trim(),
          email: cleanEmail,
          phone: cleanPhone,
          passwordHash,
          role: 'OWNER',
          status: 'ACTIVE',
          lastLoginAt: new Date(),
        },
      });

      return { business, user };
    });

    // 6. Buat JWT
    const token = generateToken({
      userId: result.user.id,
      businessId: result.business.id,
      role: result.user.role,
      name: result.user.name,
      email: result.user.email,
      tokenVersion: result.user.tokenVersion,
    });

    return res.status(201).json({
      success: true,
      message: 'Registrasi pemilik usaha dan profil bisnis berhasil.',
      data: {
        token,
        user: serializeUser(result.user),
        business: serializeBusiness(result.business),
      },
    });
  } catch (error) {
    next(error);
  }
};

const login = async (req, res, next) => {
  try {
    const { identifier, password } = req.body;
    const cleanIdentifier = identifier.trim();

    // Cari user berdasarkan email atau nomor HP
    const user = await prisma.user.findFirst({
      where: {
        OR: [
          { email: cleanIdentifier.toLowerCase() },
          { phone: cleanIdentifier },
        ],
      },
      include: {
        business: true,
      },
    });

    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Kredensial tidak valid. Email/Nomor HP atau kata sandi salah.',
        errors: ['Invalid credentials'],
      });
    }

    // Validasi password
    const isPasswordValid = await bcrypt.compare(password, user.passwordHash);
    if (!isPasswordValid) {
      return res.status(401).json({
        success: false,
        message: 'Kredensial tidak valid. Email/Nomor HP atau kata sandi salah.',
        errors: ['Invalid credentials'],
      });
    }

    // FR-03: Validasi status user dan bisnis
    if (user.status !== 'ACTIVE') {
      return res.status(403).json({
        success: false,
        message: 'Akun Anda dinonaktifkan. Silakan hubungi admin.',
        errors: [`User status is ${user.status}`],
      });
    }

    if (!user.business || user.business.status !== 'ACTIVE') {
      return res.status(403).json({
        success: false,
        message: 'Layanan bisnis toko Anda berstatus nonaktif atau ditangguhkan.',
        errors: [`Business status is ${user.business ? user.business.status : 'UNKNOWN'}`],
      });
    }

    // Update lastLoginAt
    const updatedUser = await prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    // Generate Token
    const token = generateToken({
      userId: user.id,
      businessId: user.business.id,
      role: user.role,
      name: user.name,
      email: user.email,
      tokenVersion: user.tokenVersion,
    });

    return res.status(200).json({
      success: true,
      message: 'Login berhasil.',
      data: {
        token,
        user: serializeUser(updatedUser),
        business: serializeBusiness(user.business),
      },
    });
  } catch (error) {
    next(error);
  }
};

const getMe = async (req, res, next) => {
  try {
    const businessId = req.user.businessId;

    // Ambil data user, bisnis, serta ringkasan statistik
    const [user, stats] = await Promise.all([
      prisma.user.findUnique({
        where: { id: req.user.id },
        include: { business: true },
      }),
      prisma.product.aggregate({
        where: {
          businessId,
          status: 'ACTIVE',
        },
        _count: { id: true },
        _sum: { currentStock: true },
      }),
    ]);

    return res.status(200).json({
      success: true,
      data: {
        user: serializeUser(user),
        business: serializeBusiness(user.business),
        summary: {
          total_active_sku: stats._count.id || 0,
          total_stock_units: stats._sum.currentStock || 0,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

const logout = async (req, res) => {
  return res.status(200).json({
    success: true,
    message: 'Logout berhasil. Hapus token dari penyimpanan lokal perangkat.',
  });
};

const changePassword = async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!await bcrypt.compare(req.body.current_password, user.passwordHash)) {
      return res.status(401).json({ success: false, message: 'Password saat ini salah.' });
    }
    await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await bcrypt.hash(req.body.new_password, 10), tokenVersion: { increment: 1 } } });
    return res.json({ success: true, message: 'Password berhasil diganti. Silakan login kembali di semua perangkat.' });
  } catch (error) { next(error); }
};

const deleteAccount = async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!await bcrypt.compare(req.body.password, user.passwordHash)) return res.status(401).json({ success: false, message: 'Password salah.' });
    if (user.role === 'OWNER') {
      await prisma.$transaction(async (tx) => {
        await tx.business.update({ where: { id: user.businessId }, data: { status: 'INACTIVE' } });
        await tx.user.updateMany({ where: { businessId: user.businessId }, data: { status: 'INACTIVE', tokenVersion: { increment: 1 } } });
      });
    } else {
      await prisma.user.update({ where: { id: user.id }, data: { status: 'INACTIVE', tokenVersion: { increment: 1 } } });
    }
    return res.json({ success: true, message: 'Akun berhasil dinonaktifkan dan sesi dicabut.' });
  } catch (error) { next(error); }
};

const normalizeDestination = (destination, channel) => channel === 'EMAIL' ? destination.trim().toLowerCase() : destination.trim();
const issueOtp = async (req, res, next) => {
  try {
    const { channel, purpose } = req.body;
    const destination = normalizeDestination(req.body.destination, channel);
    if (channel === 'PHONE') return res.status(501).json({ success: false, message: 'Pengiriman SMS belum dikonfigurasi; gunakan channel EMAIL.' });
    const user = await prisma.user.findFirst({ where: { email: destination } });
    // Respond identically for unknown addresses to prevent account enumeration.
    const since = new Date(Date.now() - 60 * 60 * 1000);
    const sent = await prisma.otpCode.count({ where: { destination, purpose, createdAt: { gte: since } } });
    const recent = await prisma.otpCode.findFirst({ where: { destination, purpose }, orderBy: { createdAt: 'desc' } });
    if (sent >= 5 || (recent && Date.now() - recent.lastSentAt.getTime() < 60_000)) return res.status(429).json({ success: false, message: 'Terlalu sering meminta kode. Coba lagi nanti.' });
    if (!user && purpose === 'RESET_PASSWORD') return res.json({ success: true, message: 'Jika alamat dapat digunakan, kode akan dikirim.' });
    if (!process.env.RESEND_API_KEY || !process.env.OTP_FROM_EMAIL) return res.status(503).json({ success: false, message: 'Layanan email OTP belum dikonfigurasi.' });
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await prisma.otpCode.create({ data: { userId: user?.id ?? null, channel: 'EMAIL', destination, purpose, codeHash: await bcrypt.hash(code, 10), expiresAt: new Date(Date.now() + 10 * 60_000) } });
    const emailResp = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ from: process.env.OTP_FROM_EMAIL, to: [destination], subject: purpose === 'RESET_PASSWORD' ? 'Kode reset password StokFlow' : 'Kode verifikasi StokFlow', text: `Kode verifikasi Anda: ${code}. Kode berlaku 10 menit.` }) });
    if (!emailResp.ok) throw new Error('Pengiriman email OTP gagal.');
    return res.json({ success: true, message: 'Jika alamat dapat digunakan, kode akan dikirim.' });
  } catch (error) { next(error); }
};

const consumeOtp = async (destination, purpose, code, consume = true) => {
  const user = await prisma.user.findFirst({ where: { email: destination } });
  const otp = await prisma.otpCode.findFirst({ where: { destination, purpose, usedAt: null, expiresAt: { gt: new Date() }, attemptCount: { lt: 5 } }, orderBy: { createdAt: 'desc' } });
  if (!otp) return null;
  const matches = await bcrypt.compare(code, otp.codeHash);
  if (!matches) { await prisma.otpCode.update({ where: { id: otp.id }, data: { attemptCount: { increment: 1 } } }); return null; }
  if (!consume) return { user, otp };
  const consumed = await prisma.otpCode.updateMany({ where: { id: otp.id, usedAt: null }, data: { usedAt: new Date() } });
  return consumed.count ? { user, otp } : null;
};

const verifyOtp = async (req, res, next) => {
  try {
    const destination = req.body.destination.trim().toLowerCase();
    const result = await consumeOtp(destination, req.body.purpose, req.body.code, req.body.purpose !== 'RESET_PASSWORD');
    if (!result) return res.status(400).json({ success: false, message: 'Kode tidak valid atau sudah kedaluwarsa.' });
    if (req.body.purpose === 'REGISTER' && result.user) await prisma.user.update({ where: { id: result.user.id }, data: { isVerified: true, emailVerifiedAt: new Date() } });
    return res.json({ success: true, message: 'Kode berhasil diverifikasi.' });
  } catch (error) { next(error); }
};

const resetPassword = async (req, res, next) => {
  try {
    const destination = req.body.destination.trim().toLowerCase();
    const result = await consumeOtp(destination, 'RESET_PASSWORD', req.body.code);
    if (!result?.user) return res.status(400).json({ success: false, message: 'Kode tidak valid atau sudah kedaluwarsa.' });
    await prisma.user.update({ where: { id: result.user.id }, data: { passwordHash: await bcrypt.hash(req.body.new_password, 10), tokenVersion: { increment: 1 } } });
    return res.json({ success: true, message: 'Password berhasil direset. Login ulang di semua perangkat.' });
  } catch (error) { next(error); }
};

module.exports = {
  register,
  login,
  getMe,
  logout,
  changePassword,
  deleteAccount,
  issueOtp,
  verifyOtp,
  resetPassword,
};
