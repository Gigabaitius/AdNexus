/**
 * @file Модель для работы с доступностью площадок
 * @module models/platform/platformAvailabilityModel
 * @requires models/BaseModel
 */

const BaseModel = require('../baseModel');
const { ValidationError, NotFoundError, BusinessError } = require('../../utils/errors');
const logger = require('../../utils/logger');
const { MODEL_LIMITS, STATUS, RANGES, PAGINATION } = require('../../constants');

class PlatformAvailabilityModel extends BaseModel {
  static tableName = 'platform_availability';

  /**
   * Создает запись доступности для площадки
   * @param {number} platformId - ID площадки
   * @param {Object} availabilityData - Данные доступности
   * @returns {Promise<Object>} Созданная запись
   */
  static async create(platformId, availabilityData = {}) {
    const query = `
      INSERT INTO ${this.tableName} (
        platform_id,
        availability_type,
        availability_schedule,
        timezone,
        advance_booking_days,
        max_booking_duration_days,
        blackout_dates,
        booked_dates,
        auto_approve_bookings,
        instant_booking_enabled
      ) VALUES (\$1, \$2, \$3, \$4, \$5, \$6, \$7, \$8, \$9, \$10)
      ON CONFLICT (platform_id) DO UPDATE SET
        availability_type = EXCLUDED.availability_type,
        advance_booking_days = EXCLUDED.advance_booking_days,
        max_booking_duration_days = EXCLUDED.max_booking_duration_days,
        instant_booking_enabled = EXCLUDED.instant_booking_enabled,
        auto_approve_bookings = EXCLUDED.auto_approve_bookings
      RETURNING *
    `;

    const result = await this.safeQuery('get', query, [
      platformId,
      availabilityData.availability_type || 'always',
      JSON.stringify(availabilityData.availability_schedule || {}),
      availabilityData.timezone || 'UTC',
      availabilityData.advance_booking_days || MODEL_LIMITS.PLATFORM.ADVANCE_BOOKING_DAYS_MIN,
      availabilityData.max_booking_duration_days || null,
      JSON.stringify(availabilityData.blackout_dates || []),
      JSON.stringify(availabilityData.booked_dates || []),
      availabilityData.auto_approve_bookings || false,
      availabilityData.instant_booking_enabled || false
    ]);

    return result;
  }

  /**
   * Находит доступность по ID площадки
   * @param {number} platformId - ID площадки
   * @returns {Promise<Object|null>} Данные доступности
   */
  static async findByPlatformId(platformId) {
    const query = `SELECT * FROM ${this.tableName} WHERE platform_id = $1`;
    const result = await this.safeQuery('get', query, [platformId]);
    
    if (result) {
      // Парсим JSON поля
      result.availability_schedule = this.parseJSON(result.availability_schedule);
      result.blackout_dates = this.parseJSON(result.blackout_dates);
      result.booked_dates = this.parseJSON(result.booked_dates);
    }
    
    return result;
  }

  /**
   * Обновляет доступность
   * @param {number} platformId - ID площадки
   * @param {Object} updates - Обновляемые поля
   * @returns {Promise<Object>} Обновленная запись
   */
  static async update(platformId, updates) {
    const allowedFields = [
      'availability_type', 'availability_schedule', 'timezone',
      'advance_booking_days', 'max_booking_duration_days',
      'blackout_dates', 'booked_dates',
      'auto_approve_bookings', 'instant_booking_enabled'
    ];

    const fieldsToUpdate = Object.keys(updates)
      .filter(key => allowedFields.includes(key));

    if (fieldsToUpdate.length === 0) {
      return this.findByPlatformId(platformId);
    }

    const jsonFields = ['availability_schedule', 'blackout_dates', 'booked_dates'];
    
    const setClause = fieldsToUpdate.map((field, index) => `${field} = $${index + 1}`).join(', ');
    const values = fieldsToUpdate.map(field => {
      if (jsonFields.includes(field) && typeof updates[field] === 'object') {
        return JSON.stringify(updates[field]);
      }
      return updates[field];
    });
    
    values.push(platformId);

    const query = `
      UPDATE ${this.tableName}
      SET ${setClause}, updated_at = CURRENT_TIMESTAMP
      WHERE platform_id = $${values.length}
      RETURNING *
    `;

    const result = await this.safeQuery('get', query, values);
    
    if (!result) {
      throw new NotFoundError('Platform availability not found');
    }

    // Парсим JSON поля в ответе
    jsonFields.forEach(field => {
      if (result[field]) {
        result[field] = this.parseJSON(result[field]);
      }
    });

    return result;
  }

  /**
   * Проверяет доступность площадки на даты
   * @param {number} platformId - ID площадки
   * @param {Date} startDate - Дата начала
   * @param {Date} endDate - Дата окончания
   * @returns {Promise<boolean>} Доступна ли площадка
   */
  static async checkAvailability(platformId, startDate, endDate) {
    const availability = await this.findByPlatformId(platformId);
    if (!availability) {
      throw new NotFoundError('Platform availability not found');
    }

    // Проверяем advance booking days
    const minBookingDate = new Date();
    minBookingDate.setDate(minBookingDate.getDate() + availability.advance_booking_days);
    
    if (startDate < minBookingDate) {
      return false;
    }

    // Проверяем максимальную длительность бронирования
    if (availability.max_booking_duration_days) {
      const duration = Math.ceil((endDate - startDate) / (1000 * 60 * 60 * 24)) + 1;
      if (duration > availability.max_booking_duration_days) {
        return false;
      }
    }

    // Проверяем blackout dates
    const blackoutDates = availability.blackout_dates || [];
    for (const blackout of blackoutDates) {
      const blackoutStart = new Date(blackout.start);
      const blackoutEnd = new Date(blackout.end);
      
      if (this.datesOverlap(startDate, endDate, blackoutStart, blackoutEnd)) {
        return false;
      }
    }

    // Проверяем booked dates
    const bookedDates = availability.booked_dates || [];
    for (const booking of bookedDates) {
      if (booking.status !== 'cancelled') {
        const bookingStart = new Date(booking.start_date);
        const bookingEnd = new Date(booking.end_date);
        
        if (this.datesOverlap(startDate, endDate, bookingStart, bookingEnd)) {
          return false;
        }
      }
    }

    // Проверяем расписание доступности
    if (availability.availability_type === 'scheduled') {
      return this.checkScheduleAvailability(
        availability.availability_schedule,
        startDate,
        endDate
      );
    }

    return true;
  }

  /**
   * Добавляет бронирование
   * @param {number} platformId - ID площадки
   * @param {Object} booking - Данные бронирования
   * @returns {Promise<Object>} Обновленная запись
   */
  static async addBooking(platformId, booking) {
    const availability = await this.findByPlatformId(platformId);
    if (!availability) {
      throw new NotFoundError('Platform availability not found');
    }

    // Проверяем доступность
    const isAvailable = await this.checkAvailability(
      platformId,
      new Date(booking.start_date),
      new Date(booking.end_date)
    );

    if (!isAvailable) {
      throw new BusinessError('Platform is not available for selected dates');
    }

    const bookedDates = availability.booked_dates || [];
    bookedDates.push({
      id: booking.campaign_platform_id,
      campaign_id: booking.campaign_id,
      start_date: booking.start_date,
      end_date: booking.end_date,
      status: booking.status || 'pending',
      created_at: new Date().toISOString()
    });

    // Сортируем по датам
    bookedDates.sort((a, b) => new Date(a.start_date) - new Date(b.start_date));

    await this.update(platformId, { booked_dates: bookedDates });

    logger.info('Booking added to availability', {
      platformId,
      bookingId: booking.campaign_platform_id
    });

    return await this.findByPlatformId(platformId);
  }

  /**
   * Обновляет статус бронирования
   * @param {number} platformId - ID площадки
   * @param {number} bookingId - ID бронирования
   * @param {string} status - Новый статус
   * @returns {Promise<Object>} Обновленная запись
   */
  static async updateBookingStatus(platformId, bookingId, status) {
    const availability = await this.findByPlatformId(platformId);
    if (!availability) {
      throw new NotFoundError('Platform availability not found');
    }

    const bookedDates = availability.booked_dates || [];
    const bookingIndex = bookedDates.findIndex(b => b.id === bookingId);
    
    if (bookingIndex === -1) {
      throw new NotFoundError('Booking not found');
    }

    bookedDates[bookingIndex].status = status;
    bookedDates[bookingIndex].updated_at = new Date().toISOString();

    await this.update(platformId, { booked_dates: bookedDates });

    return await this.findByPlatformId(platformId);
  }

  /**
   * Удаляет бронирование
   * @param {number} platformId - ID площадки
   * @param {number} bookingId - ID бронирования
   * @returns {Promise<Object>} Обновленная запись
   */
  static async removeBooking(platformId, bookingId) {
    const availability = await this.findByPlatformId(platformId);
    if (!availability) {
      throw new NotFoundError('Platform availability not found');
    }

    const bookedDates = (availability.booked_dates || [])
      .filter(b => b.id !== bookingId);

    await this.update(platformId, { booked_dates: bookedDates });

    return await this.findByPlatformId(platformId);
  }

  /**
   * Добавляет blackout период
   * @param {number} platformId - ID площадки
   * @param {Object} blackout - Период недоступности
   * @returns {Promise<Object>} Обновленная запись
   */
  static async addBlackoutPeriod(platformId, blackout) {
    const availability = await this.findByPlatformId(platformId);
    if (!availability) {
      throw new NotFoundError('Platform availability not found');
    }

    const blackoutDates = availability.blackout_dates || [];
    blackoutDates.push({
      start: blackout.start,
      end: blackout.end,
      reason: blackout.reason,
      created_at: new Date().toISOString()
    });

    await this.update(platformId, { blackout_dates: blackoutDates });

    return await this.findByPlatformId(platformId);
  }

  /**
   * Находит площадки доступные на даты
   * @param {Date} startDate - Дата начала
   * @param {Date} endDate - Дата окончания
   * @param {Object} options - Дополнительные опции
   * @returns {Promise<Array>} Массив площадок
   */
  static async findAvailable(startDate, endDate, options = {}) {
    const { instant_booking_only = false } = options;

    let query = `
      SELECT 
        pa.*,
        p.name,
        p.type,
        p.status
      FROM ${this.tableName} pa
      JOIN platforms p ON pa.platform_id = p.id
      WHERE p.status = 'active'
        AND p.deleted_at IS NULL
    `;

    if (instant_booking_only) {
      query += ' AND pa.instant_booking_enabled = TRUE';
    }

    const results = await this.safeQuery('all', query);
    
    // Фильтруем по доступности
    const available = [];
    for (const result of results) {
      result.availability_schedule = this.parseJSON(result.availability_schedule);
      result.blackout_dates = this.parseJSON(result.blackout_dates);
      result.booked_dates = this.parseJSON(result.booked_dates);
      
      const isAvailable = await this.checkAvailability(
        result.platform_id,
        startDate,
        endDate
      );
      
      if (isAvailable) {
        available.push(result);
      }
    }

    return available;
  }

  /**
   * Получает календарь занятости площадки
   * @param {number} platformId - ID площадки
   * @param {Date} startDate - Начало периода
   * @param {Date} endDate - Конец периода
   * @returns {Promise<Object>} Календарь занятости
   */
  static async getAvailabilityCalendar(platformId, startDate, endDate) {
    const availability = await this.findByPlatformId(platformId);
    if (!availability) {
      throw new NotFoundError('Platform availability not found');
    }

    const calendar = {};
    const current = new Date(startDate);
    
    while (current <= endDate) {
      const dateKey = current.toISOString().split('T')[0];
      calendar[dateKey] = {
        available: true,
        reason: null
      };
      
      // Проверяем blackout
      for (const blackout of (availability.blackout_dates || [])) {
        if (current >= new Date(blackout.start) && current <= new Date(blackout.end)) {
          calendar[dateKey] = {
            available: false,
            reason: blackout.reason || 'blackout'
          };
          break;
        }
      }
      
      // Проверяем бронирования
      if (calendar[dateKey].available) {
        for (const booking of (availability.booked_dates || [])) {
          if (booking.status !== 'cancelled' &&
current >= new Date(booking.start_date) && 
              current <= new Date(booking.end_date)) {
            calendar[dateKey] = {
              available: false,
              reason: 'booked',
              booking_id: booking.id
            };
            break;
          }
        }
      }
      
      current.setDate(current.getDate() + 1);
    }

    return calendar;
  }

  /**
   * Получает статистику занятости
   * @param {number} platformId - ID площадки
   * @param {Object} period - Период анализа
   * @returns {Promise<Object>} Статистика занятости
   */
  static async getOccupancyStats(platformId, period = {}) {
    const availability = await this.findByPlatformId(platformId);
    if (!availability) {
      throw new NotFoundError('Platform availability not found');
    }

    const { start_date = new Date(), days = 30 } = period;
    const endDate = new Date(start_date);
    endDate.setDate(endDate.getDate() + days);

    let totalDays = days;
    let bookedDays = 0;
    let blackoutDays = 0;

    const current = new Date(start_date);
    while (current <= endDate) {
      // Проверяем blackout
      for (const blackout of (availability.blackout_dates || [])) {
        if (current >= new Date(blackout.start) && current <= new Date(blackout.end)) {
          blackoutDays++;
          break;
        }
      }
      
      // Проверяем бронирования
      for (const booking of (availability.booked_dates || [])) {
        if (booking.status !== 'cancelled' &&
            current >= new Date(booking.start_date) && 
            current <= new Date(booking.end_date)) {
          bookedDays++;
          break;
        }
      }
      
      current.setDate(current.getDate() + 1);
    }

    const availableDays = totalDays - bookedDays - blackoutDays;
    const occupancyRate = (bookedDays / (totalDays - blackoutDays)) * 100;

    return {
      total_days: totalDays,
      available_days: availableDays,
      booked_days: bookedDays,
      blackout_days: blackoutDays,
      occupancy_rate: Math.round(occupancyRate * 100) / 100,
      bookings_count: (availability.booked_dates || []).filter(b => b.status !== 'cancelled').length
    };
  }

  /**
   * Проверяет пересечение дат
   * @private
   * @param {Date} start1 - Начало периода 1
   * @param {Date} end1 - Конец периода 1
   * @param {Date} start2 - Начало периода 2
   * @param {Date} end2 - Конец периода 2
   * @returns {boolean} Пересекаются ли периоды
   */
  static datesOverlap(start1, end1, start2, end2) {
    return start1 <= end2 && end1 >= start2;
  }

  /**
   * Проверяет доступность по расписанию
   * @private
   * @param {Object} schedule - Расписание
   * @param {Date} startDate - Дата начала
   * @param {Date} endDate - Дата окончания
   * @returns {boolean} Доступна ли площадка по расписанию
   */
  static checkScheduleAvailability(schedule, startDate, endDate) {
    // Упрощенная проверка - в реальном приложении была бы более сложная логика
    // проверки рабочих часов, дней недели и т.д.
    
    if (!schedule || Object.keys(schedule).length === 0) {
      return true;
    }

    // Пример структуры расписания:
    // {
    //   "monday": { "start": "09:00", "end": "18:00" },
    //   "tuesday": { "start": "09:00", "end": "18:00" },
    //   ...
    // }

    const current = new Date(startDate);
    while (current <= endDate) {
      const dayName = current.toLocaleDateString('en-US', { weekday: 'lowercase' });
      const daySchedule = schedule[dayName];
      
      if (!daySchedule || daySchedule.closed) {
        return false;
      }
      
      current.setDate(current.getDate() + 1);
    }

    return true;
  }

  /**
   * Оптимизирует календарь бронирований
   * @param {number} platformId - ID площадки
   * @returns {Promise<number>} Количество оптимизированных записей
   */
  static async optimizeBookings(platformId) {
    const availability = await this.findByPlatformId(platformId);
    if (!availability) {
      throw new NotFoundError('Platform availability not found');
    }

    const bookedDates = availability.booked_dates || [];
    
    // Удаляем старые отмененные бронирования
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - 30);
    
    const optimized = bookedDates.filter(booking => {
      if (booking.status === 'cancelled') {
        return new Date(booking.end_date) > cutoffDate;
      }
      return true;
    });

    const removed = bookedDates.length - optimized.length;
    
    if (removed > 0) {
      await this.update(platformId, { booked_dates: optimized });
      logger.info('Bookings optimized', { platformId, removed });
    }

    return removed;
  }

  /**
   * Получает статистику доступности
   * @returns {Promise<Object>} Статистика
   */
  static async getStatistics() {
    const query = `
      SELECT 
        COUNT(*) as total,
        COUNT(CASE WHEN availability_type = 'always' THEN 1 END) as always_available,
        COUNT(CASE WHEN availability_type = 'scheduled' THEN 1 END) as scheduled,
        COUNT(CASE WHEN availability_type = 'request_only' THEN 1 END) as request_only,
        COUNT(CASE WHEN instant_booking_enabled = TRUE THEN 1 END) as instant_booking,
        COUNT(CASE WHEN auto_approve_bookings = TRUE THEN 1 END) as auto_approve,
        AVG(advance_booking_days) as avg_advance_booking,
        AVG(CASE WHEN max_booking_duration_days IS NOT NULL THEN max_booking_duration_days END) as avg_max_duration
      FROM ${this.tableName}
    `;

    const result = await this.safeQuery('get', query);
    
    return {
      total: parseInt(result.total) || 0,
      by_type: {
        always: parseInt(result.always_available) || 0,
        scheduled: parseInt(result.scheduled) || 0,
        request_only: parseInt(result.request_only) || 0
      },
      features: {
        instant_booking: parseInt(result.instant_booking) || 0,
        auto_approve: parseInt(result.auto_approve) || 0
      },
      averages: {
        advance_booking_days: parseFloat(result.avg_advance_booking || 1).toFixed(1),
        max_duration_days: parseFloat(result.avg_max_duration || 30).toFixed(1)
      }
    };
  }

  /**
   * Парсит JSON строку безопасно
   * @private
   * @param {string} jsonString - JSON строка
   * @returns {Object|Array|null} Распарсенный объект
   */
  static parseJSON(jsonString) {
    try {
      return jsonString ? JSON.parse(jsonString) : null;
    } catch (e) {
      return null;
    }
  }
}

module.exports = PlatformAvailabilityModel;