/**
 * Скрипт для создания первого администратора
 * Запуск: node backend/scripts/createAdmin.js
 */
const { database } = require('../config/database');
const { runMigrations } = require('../migrations/migrationRunner');
const AuthService = require('../services/user/authService');
const readline = require('readline');
const { createUserSchema } = require('../validation/userSchemas');

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

async function createAdmin() {
  await runMigrations();
  
  console.log('=== Создание администратора ===');
  
  // Проверяем, есть ли уже администраторы
  const existingAdmin = await database.get(
    `SELECT id FROM users WHERE is_admin::boolean LIMIT 1`
  );
  
  if (existingAdmin) {
    console.log('⚠️  Администратор уже существует!');
    const answer = await new Promise(resolve => {
      rl.question('Создать еще одного? (y/n): ', resolve);
    });
    if (answer.toLowerCase() !== 'y') {
      return;
    }
  }
  
  // Запрашиваем данные
  const username = await new Promise(resolve => {
    rl.question('Username: ', resolve);
  });
  
  const email = await new Promise(resolve => {
    rl.question('Email: ', resolve);
  });
  
  const password = await new Promise(resolve => {
    rl.question('Password: ', resolve);
  });
  
  const fields = await createUserSchema.validateAsync({
    username, email, password, is_admin: true, is_moderator: true
  });
  const result = await AuthService.register(fields, {}, false);
  console.log('Создан администратор с ID', result.user.id);
}

createAdmin().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(async () => {
  rl.close();
  await database.close();
});
