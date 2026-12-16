// Signs in with a Personal API key (Garmin Connect settings, "Personal API
// Key"). Give it as GARMIN_PERSONAL_API_KEY, or in .garmin-tokens/personal_api_key.
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const nodeTest = require('node:test');
const { load, root } = require('../helpers/dist');

const keyFile = path.join(root, '.garmin-tokens', 'personal_api_key');
const key =
    process.env.GARMIN_PERSONAL_API_KEY ||
    (fs.existsSync(keyFile) ? fs.readFileSync(keyFile, 'utf8').trim() : '');
const skip =
    process.env.GARMIN_LIVE !== '1'
        ? 'set GARMIN_LIVE=1'
        : key
        ? false
        : 'no Personal API key';

let signedIn;
const client = () => {
    signedIn = signedIn || load().GarminConnect.fromApiKey(key);
    return signedIn;
};
const live = (name, body) =>
    nodeTest(name, { skip, timeout: 60000 }, async () => body(await client()));

live('the key is exchanged for a 24 hour token', async (gc) => {
    const token = gc.client.oauth2Token;
    const hours = (token.expires_at - Date.now() / 1000) / 3600;
    assert.ok(hours > 23 && hours <= 24, `lifetime was ${hours}h`);
    assert.ok(gc.client.url.GC_API.startsWith('https://personal.'));
});

live('activities can be listed', async (gc) => {
    const activities = await gc.getActivities(0, 1);
    assert.ok(Array.isArray(activities));
});

live('heart rate and sleep can be read', async (gc) => {
    assert.ok(await gc.getHeartRate());
    assert.ok(await gc.getSleep());
});

live('the display name comes from the settings', async (gc) => {
    assert.strictEqual(typeof (await gc.getDisplayName()), 'string');
});

live('a rejected token is replaced and the request retried', async (gc) => {
    gc.client.oauth2Token.access_token = 'not-a-token';
    assert.ok(Array.isArray(await gc.getActivities(0, 1)));
    assert.notStrictEqual(gc.client.oauth2Token.access_token, 'not-a-token');
});

live('an expired token is renewed before the request', async (gc) => {
    const before = gc.client.oauth2Token.access_token;
    gc.client.oauth2Token.expires_at = Date.now() / 1000 - 10;
    assert.ok(Array.isArray(await gc.getActivities(0, 1)));
    assert.ok(gc.client.oauth2Token.expires_at > Date.now() / 1000 + 3600);
    assert.ok(before);
});

nodeTest('a wrong key is refused', { skip, timeout: 60000 }, async () => {
    const { GarminConnect } = load();
    await assert.rejects(GarminConnect.fromApiKey('not-a-key'));
});

// gc.personal. Only the shape is checked: the data is personal.
const day = (n) => new Date(Date.now() - n * 24 * 3600 * 1000);
const listOrNull = (value) => assert.ok(value === null || Array.isArray(value));

live('personal: settings and heart rate zones', async (gc) => {
    assert.strictEqual(
        typeof (await gc.personal.getSettings()).displayName,
        'string'
    );
    assert.ok(await gc.personal.getHeartRateZones());
});

live('personal: ranges of statistics', async (gc) => {
    for (const method of ['getSteps', 'getStress', 'getHydration']) {
        const days = await gc.personal[method](day(40), day(1));
        assert.ok(Array.isArray(days), method);
    }
});

live('personal: daily summaries and sleep summaries', async (gc) => {
    assert.ok(await gc.personal.getDailySummary(day(1)));
    assert.ok(
        Array.isArray(await gc.personal.getDailySummaries(day(20), day(1)))
    );
    assert.ok(
        Array.isArray(await gc.personal.getSleepSummaries(day(20), day(1)))
    );
});

live('personal: weight, body battery, hrv, max metrics', async (gc) => {
    assert.ok((await gc.personal.getWeight(day(30), day(1))) !== undefined);
    assert.ok(Array.isArray(await gc.personal.getBodyBattery(day(10), day(1))));
    assert.ok(Array.isArray(await gc.personal.getHrvRange(day(10), day(1))));
    assert.ok((await gc.personal.getMaxMetrics(day(30), day(1))) !== undefined);
});

live('personal: single days', async (gc) => {
    for (const method of [
        'getSleep',
        'getHeartRate',
        'getHrv',
        'getFitnessAge',
        'getNutritionLog'
    ]) {
        const value = await gc.personal[method](day(1));
        assert.ok(value === null || typeof value === 'object', method);
    }
});
