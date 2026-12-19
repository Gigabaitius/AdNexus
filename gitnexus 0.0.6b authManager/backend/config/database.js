/**
 * @file Конфигурация подключения к PostgreSQL
 * @module config/database
 * @requires pg
 * @requires dotenv
 */

const { AsyncLocalStorage } = require('node:async_hooks');
const { Pool } = require('pg');
const path = require('path');
require('dotenv').config({ path: [path.join(__dirname, '../.env'), '.env'], quiet: true });
const logger = require('../utils/logger');
const { DATABASE } = require('../constants/index');

/**
 * Конфигурация подключения к PostgreSQL
 */
const poolConfig = {
  host: process.env.DB_HOST || 'localhost',
  port: process.env.DB_PORT || DATABASE.DEFAULT_PORT, // Заменено 3000 на константу
  database: process.env.DB_NAME || 'adnexus',
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD,
  ssl: process.env.DB_SSL === 'true',
  max: DATABASE.POOL_MAX_CLIENTS, // Заменено 20
  idleTimeoutMillis: DATABASE.POOL_IDLE_TIMEOUT, // Заменено 30000
  connectionTimeoutMillis: DATABASE.POOL_CONNECTION_TIMEOUT, // Заменено 2000
};

/**
 * Класс для работы с PostgreSQL
 */
class Database {
  constructor(config) {
    this.pool = new Pool(config);
    this.context = new AsyncLocalStorage();
    this.connected = false;
    
    // Обработка ошибок пула
    this.pool.on('error', (err) => {
      logger.error('Unexpected database pool error:', err);
    });
  }

  /**
   * Проверяет соединение с БД
   * @returns {Promise<void>}
   */
  async testConnection() {
    try {
      const client = await this.pool.connect();
      await client.query('SELECT NOW()');
      client.release();
      this.connected = true;
      logger.info('Connected to PostgreSQL database');
    } catch (err) {
      logger.error('Failed to connect to PostgreSQL:', err);
      throw err;
    }
  }

  /**
   * Выполняет запрос и возвращает все строки
   * @param {string} sql - SQL запрос
   * @param {Array} params - Параметры ($1, $2, etc.)
   * @returns {Promise<Array>}
   */
  async all(sql, params = []) {
    try {
      const result = await (this.context.getStore() ?? this.pool).query(sql, params);
      return result.rows;
    } catch (err) {
      logger.error('Database query error:', { code: err.code });
      throw err;
    }
  }

  /**
   * Выполняет запрос и возвращает одну строку
   * @param {string} sql - SQL запрос
   * @param {Array} params - Параметры
   * @returns {Promise<Object|undefined>}
   */
  async get(sql, params = []) {
    try {
      const result = await (this.context.getStore() ?? this.pool).query(sql, params);
      return result.rows[0];
    } catch (err) {
      logger.error('Database query error:', { code: err.code });
      throw err;
    }
  }

  /**
   * Выполняет INSERT, UPDATE или DELETE
   * @param {string} sql - SQL запрос
   * @param {Array} params - Параметры
   * @returns {Promise<{lastID: number, changes: number}>}
   */
  async run(sql, params = []) {
    try {
      const result = await (this.context.getStore() ?? this.pool).query(sql, params);
      
      // Эмуляция SQLite интерфейса для совместимости
      return {
        lastID: result.rows[0]?.id || null,
        changes: result.rowCount
      };
    } catch (err) {
      logger.error('Database query error:', { code: err.code });
      throw err;
    }
  }

  // Keep all model calls within this operation on the same connection.
  async withTransaction(operation) {
    if (this.context.getStore()) return operation();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await this.context.run(client, operation);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Начинает транзакцию
   * @returns {Promise<Object>} Клиент для транзакции
   */
  async beginTransaction() {
    const client = await this.pool.connect();
    await client.query('BEGIN');
    return client;
  }

  /**
   * Коммитит транзакцию
   * @param {Object} client - Клиент транзакции
   * @returns {Promise<void>}
   */
  async commit(client) {
    try {
      await client.query('COMMIT');
    } finally {
      client.release();
    }
  }

  /**
   * Откатывает транзакцию
   * @param {Object} client - Клиент транзакции
   * @returns {Promise<void>}
   */
  async rollback(client) {
    try {
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  }

  /**
   * Закрывает пул соединений
   * @returns {Promise<void>}
   */
  async close() {
    await this.pool.end();
    this.connected = false;
    logger.info('Database connection pool closed');
  }
}

// Создаем единственный экземпляр
const database = new Database(poolConfig);

/**
 * Инициализирует подключение к базе данных
 * @returns {Promise<void>}
 */
async function initializeDatabase() {
  await database.testConnection();
}

module.exports = { 
  database, 
  initializeDatabase 
};

