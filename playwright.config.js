const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
    testDir: './test/e2e',
    fullyParallel: false,
    workers: 1,
    timeout: 120000,
    expect: {
        timeout: 30000,
    },
    retries: process.env.CI ? 1 : 0,
    reporter: [['list']],
    outputDir: 'test-results',
    use: {
        headless: true,
        locale: 'en-US',
        viewport: { width: 1280, height: 720 },
        channel: process.env.CY_E2E_CHANNEL || 'chrome',
        launchOptions: {
            args: [
                '--autoplay-policy=no-user-gesture-required',
                '--no-sandbox',
                '--disable-dev-shm-usage',
            ],
        },
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
        video: 'off',
    },
});
