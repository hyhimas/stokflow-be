const { z } = require('zod');

const uuidParamSchema = z.object({
  id: z.string().uuid('Format parameter ID harus berupa UUID v4 yang valid'),
});

module.exports = {
  uuidParamSchema,
};
