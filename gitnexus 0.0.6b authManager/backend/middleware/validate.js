// *project*/backend/middleware/validate.js

/**
 * @typedef {import('joi').Schema} JoiSchema
 * @typedef {import('express').Request} Request
 * @typedef {import('express').Response} Response
 * @typedef {import('express').NextFunction} NextFunction
 */

/**
 * Создает middleware для валидации данных запроса с помощью Joi
 * @param {JoiSchema} schema - Joi схема для валидации
 * @param {string} [property='body'] - Свойство request для валидации ('body', 'query', 'params')
 * @returns {Function} Express middleware функция
 * @example
 * // Валидация body
 * router.post('/users', validate(userSchema), controller.createUser)
 * 
 * // Валидация query параметров
 * router.get('/users', validate(querySchema, 'query'), controller.getUsers)
 */
const validate = (schema, property = 'body') => {
  return (req, res, next) => {
    // Валидируем данные из указанного свойства request
    const { error, value } = schema.validate(req[property] ?? {}, {
      abortEarly: false, // Показать все ошибки, а не только первую
      stripUnknown: true, // Удалить неизвестные поля
      convert: true, 
      errors: {
        language: 'en', // Язык сообщений
        render: true
      }
    });

    if (error) {
      // Форматируем ошибки валидации для лучшей читаемости
      const errors = error.details.map(detail => {
        
        // Убираем кавычки из пути
        const field = detail.path.join('.').replace(/"/g, '');
        // Форматируем сообщение
        let message = detail.message.replace(/"/g, '');

        return {
          field: field,
          message: message,
          type: detail.type
        };
      });

      // Создаем общее сообщение об ошибке
      const errorMessages = errors.map(e => e.message);
      const uniqueMessages = [...new Set(errorMessages)];

      return res.status(400).json({
        success: false,
        message: 'Validation error',
        error: uniqueMessages.join('. '),
        errors: errors
      });
    }

    // Заменяем данные на валидированные (с приведением типов и значениями по умолчанию)
    if (property === 'query') {
      // Express 5 exposes query as a read-only getter.
      Object.defineProperty(req, 'query', { value, configurable: true, writable: true });
    } else {
      req[property] = value;
    }
    next();
  };
};

module.exports = validate;