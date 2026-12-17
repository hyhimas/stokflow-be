const { ZodError } = require('zod');

const isPrismaError = (err) => {
  if (!err) return false;
  if (typeof err.name === 'string' && err.name.startsWith('Prisma')) return true;
  if (typeof err.code === 'string' && /^P\d{4}$/.test(err.code)) return true;
  return false;
};

const errorHandler = (err, req, res, next) => {
  console.error(`[Error] ${req.method} ${req.originalUrl}:`, err);

  // 1. Tangani Zod Validation Error (HTTP 400)
  if (err instanceof ZodError) {
    const errorDetails = err.errors.map((e) => {
      const field = e.path.join('.');
      return `${field ? field + ': ' : ''}${e.message}`;
    });

    return res.status(400).json({
      success: false,
      message: 'Validasi input gagal.',
      errors: errorDetails,
    });
  }

  // 2. Tangani JSON SyntaxError dari body parser (HTTP 400)
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({
      success: false,
      message: 'Format JSON pada request body tidak valid.',
      errors: ['Invalid JSON payload'],
    });
  }

  // 3. Tangani seluruh error Prisma agar detail internal/SQL tidak pernah bocor ke client
  if (isPrismaError(err)) {
    if (err.code === 'P2002') {
      const target = Array.isArray(err.meta?.target) ? err.meta.target.join(', ') : 'data';
      return res.status(409).json({
        success: false,
        message: `Konflik data. Nilai pada ${target} sudah digunakan.`,
        errors: ['Unique constraint violation'],
      });
    }

    if (err.code === 'P2025') {
      return res.status(404).json({
        success: false,
        message: 'Data yang diminta tidak ditemukan.',
        errors: ['Record not found'],
      });
    }

    if (err.code === 'P2003') {
      return res.status(400).json({
        success: false,
        message: 'Data relasi tidak valid atau tidak ditemukan.',
        errors: ['Invalid reference'],
      });
    }

    if (err.code === 'P2023' || err.code === 'P2000' || err.name === 'PrismaClientValidationError') {
      return res.status(400).json({
        success: false,
        message: 'Format parameter atau data permintaan tidak valid.',
        errors: ['Invalid request data format'],
      });
    }

    if (
      err.name === 'PrismaClientInitializationError' ||
      err.name === 'PrismaClientRustPanicError' ||
      err.code === 'P1001' ||
      err.code === 'P1002'
    ) {
      return res.status(503).json({
        success: false,
        message: 'Layanan database sedang tidak tersedia sementara.',
        errors: ['Database service unavailable'],
      });
    }

    return res.status(500).json({
      success: false,
      message: 'Terjadi kesalahan pemrosesan data pada server.',
      errors: ['Database processing error'],
    });
  }

  // 4. Tangani Custom HTTP Error (dari controller) vs unexpected 500 error
  const statusCode = err.statusCode || err.status || 500;
  const isServerError = statusCode >= 500;
  const message = isServerError
    ? 'Terjadi kesalahan internal pada server.'
    : err.message || 'Permintaan tidak dapat diproses.';

  const errors = isServerError
    ? ['Internal server error']
    : Array.isArray(err.errors)
      ? err.errors
      : [message];

  return res.status(statusCode).json({
    success: false,
    message,
    errors,
  });
};

module.exports = errorHandler;
