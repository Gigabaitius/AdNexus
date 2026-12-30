const { availableParallelism } = require('node:os');
const { defineConfig } = require('@playwright/test');

// Each Playwright project starts a fresh worker, API and disposable database.
// A shared worker otherwise exhausts the real 100 registrations per IP per
// 15 minutes. Keep the viewport names for --project=mobile and --project=desktop.
const accounts = '**/{access,basics,adObjects,adReports,availability,ownership,placements,platformAccess,requestRecovery}.spec.js';
const delivery = '**/{disputeAssignments,execution,pilot,publications,reliability,replacements,reports,reputation,results,settlement}.spec.js';

function splitByWorkflow(project) {
  return [
    { ...project, testMatch: accounts },
    { ...project, testMatch: delivery },
    // Include new specs by default.
    { ...project, testIgnore: [accounts,delivery] }
  ];
}

module.exports = defineConfig({
  testDir: './e2e',
  // On two CPUs Chromium shares the machine with the API and PostgreSQL.
  workers: availableParallelism() <= 2 ? 1 : 2,
  use: {
    browserName: 'chromium',
    launchOptions: { executablePath: process.env.CHROMIUM_PATH || undefined },
    screenshot: 'only-on-failure',
    actionTimeout: 8000
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1366, height: 900 } } },
    { name: 'mobile', use: { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true } }
  ].flatMap(splitByWorkflow)
});
