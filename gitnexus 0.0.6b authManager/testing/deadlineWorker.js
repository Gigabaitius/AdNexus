// Child process for the restart test. Only use the parent's disposable services.
if (process.env.NODE_ENV !== 'test' || !/^adnexus_test_[a-f0-9]{20}$/.test(process.env.DB_NAME) ||
    process.env.MAIL_MODE !== 'smtp' || process.env.SMTP_HOST !== '127.0.0.1') {
  throw new Error('Expected the integration test database and mailbox');
}
const { database } = require('../backend/config/database');
const deadlines = require('../backend/services/campaign/deadlines');
if (process.argv[2] === 'stop-after-claim') {
  require('../backend/services/user/accountMail').deadline = () => process.exit(85);
}
deadlines.run().finally(() => database.close());
