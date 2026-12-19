// config/paths.js - новый файл для централизации путей
const path = require('path');

module.exports = {
  // Директории
  LOGS_DIR: path.join(__dirname, '../logs'),
  MIGRATIONS_DIR: path.join(__dirname, '../migrations')
};