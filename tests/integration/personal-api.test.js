// Signing in with a Personal API key, using a fake axios adapter.
const test = require('node:test');
const assert = require('node:assert');
const { load } = require('../helpers/dist');

const { GarminConnect } = load();

console.log = () => {};
console.error = () => {};

const TOKEN_PATH =
    '/personalapitoken-service/personal-api/personal-api-key/token';
const HOST = 'https://personal.connectapi.garmin.com';

const jwt = (exp, id = 'a') =>
    [
        'e30',
        Buffer.from(JSON.stringify({ exp, id })).toString('base64url'),
        'sig'
    ].join('.');
const inHours = (h) => Math.floor(Date.now() / 1000 + h * 3600);

/**
 * Fake Garmin. `exchange` answers the key exchange, `data` the other requests.
 * Both get the request config and return `[status, body]`.
 */
function fake({ exchange, data = () => [200, { ok: true }] }) {
    const calls = [];
    const adapter = async (config) => {
        calls.push(config);
        const isToken = config.url.endsWith(TOKEN_PATH);
        const [status, body] = isToken ? exchange(config) : data(config);
        const response = {
            status,
            data: body,
            headers: {},
            config,
            statusText: ''
        };
        if (status >= 400) {
            const error = new Error(`status ${status}`);
            Object.assign(error, {
                isAxiosError: true,
                config,
                response
            });
            throw error;
        }
        return response;
    };
    const gc = new GarminConnect({ username: '', password: '' });
    gc.client.client.defaults.adapter = adapter;
    return {
        gc,
        calls,
        tokens: () => calls.filter((c) => c.url.endsWith(TOKEN_PATH))
    };
}

test('the key is exchanged on the personal host and sent as ApiKey', async () => {
    const { gc, tokens } = fake({ exchange: () => [200, jwt(inHours(24))] });
    await gc.loginWithApiKey('  my-key\n');
    const [call] = tokens();
    assert.strictEqual(call.method, 'post');
    assert.strictEqual(call.url, HOST + TOKEN_PATH);
    assert.strictEqual(call.headers.Authorization, 'ApiKey my-key');
    assert.strictEqual(gc.client.oauth2Token.token_type, 'Bearer');
    assert.ok(Math.abs(gc.client.oauth2Token.expires_in - 86400) < 5);
});

test('requests carry the access token as a Bearer header', async () => {
    const token = jwt(inHours(24));
    const { gc, calls } = fake({ exchange: () => [200, token] });
    await gc.loginWithApiKey('k');
    await gc.get(`${HOST}/activitylist-service/activities/search/activities`);
    const request = calls.at(-1);
    assert.strictEqual(request.headers.Authorization, `Bearer ${token}`);
});

test('a rejected token is replaced once and the request retried', async () => {
    let n = 0;
    const seen = [];
    const { gc, tokens } = fake({
        exchange: () => [200, jwt(inHours(24), `t${++n}`)],
        data: (config) => {
            seen.push(config.headers.Authorization);
            return seen.length === 1 ? [401, {}] : [200, { ok: true }];
        }
    });
    await gc.loginWithApiKey('k');
    assert.deepStrictEqual(await gc.get(`${HOST}/x`), { ok: true });
    assert.strictEqual(tokens().length, 2);
    assert.notStrictEqual(seen[0], seen[1]);
});

test('a token about to run out is renewed before the request', async () => {
    let n = 0;
    const { gc, tokens } = fake({
        exchange: () => [200, jwt(n++ ? inHours(24) : inHours(0.001), `t${n}`)]
    });
    await gc.loginWithApiKey('k');
    await gc.get(`${HOST}/x`);
    assert.strictEqual(tokens().length, 2);
    await gc.get(`${HOST}/x`);
    assert.strictEqual(tokens().length, 2);
});

test('a wrong key is refused, and nothing waits on the refresh', async () => {
    const { gc, tokens } = fake({ exchange: () => [401, {}] });
    await assert.rejects(gc.loginWithApiKey('bad'));
    assert.strictEqual(tokens().length, 1);
    assert.strictEqual(gc.client.personalApiKey, undefined);
});

test('an answer that is not a JWT is refused', async () => {
    const { gc } = fake({ exchange: () => [200, 'not a token'] });
    await assert.rejects(gc.loginWithApiKey('k'), /exp claim/);
});

test('an empty key is refused without a request', async () => {
    const { gc, calls } = fake({ exchange: () => [200, jwt(inHours(24))] });
    await assert.rejects(gc.loginWithApiKey('  '), /Missing Personal API key/);
    assert.strictEqual(calls.length, 0);
});

test('fromApiKey returns a signed in client', async () => {
    const original = GarminConnect.prototype.loginWithApiKey;
    let key;
    GarminConnect.prototype.loginWithApiKey = async function (k) {
        key = k;
        return this;
    };
    try {
        const gc = await GarminConnect.fromApiKey('abc');
        assert.ok(gc instanceof GarminConnect);
        assert.strictEqual(key, 'abc');
    } finally {
        GarminConnect.prototype.loginWithApiKey = original;
    }
});

test('the display name comes from the settings, the profile id is unavailable', async () => {
    const { gc, calls } = fake({
        exchange: () => [200, jwt(inHours(24))],
        data: () => [200, { displayName: 'someone' }]
    });
    await gc.loginWithApiKey('k');
    assert.strictEqual(await gc.getDisplayName(), 'someone');
    await assert.rejects(gc.getProfileId(), /cannot read/);
    assert.ok(
        calls.some(
            (c) => c.url === `${HOST}/userprofile-service/userprofile/settings`
        )
    );
});

// ---- gc.personal ----

const d = (s) => new Date(`${s}T12:00:00`);

async function personal(data) {
    const f = fake({ exchange: () => [200, jwt(inHours(24))], data });
    await f.gc.loginWithApiKey('k');
    const requests = () =>
        f.calls
            .filter((c) => !c.url.endsWith(TOKEN_PATH))
            .map((c) => ({
                path: new URL(c.url).pathname,
                query: { ...(c.params || {}) }
            }));
    return { ...f, requests };
}

const single = [
    ['getSettings', [], '/userprofile-service/userprofile/settings'],
    ['getHeartRateZones', [], '/biometric-service/heartRateZones/v2'],
    [
        'getWeight',
        [d('2026-03-01'), d('2026-03-07')],
        '/weight-service/weight/range/2026-03-01/2026-03-07',
        { includeAll: true }
    ],
    [
        'getWeightGoals',
        [d('2026-03-01'), d('2026-03-07')],
        '/goal-service/goal/user/effective/weightgoal/2026-03-01/2026-03-07'
    ],
    [
        'getDailySummary',
        [d('2026-03-05')],
        '/usersummary-service/usersummary/daily',
        { calendarDate: '2026-03-05' }
    ],
    [
        'getSleep',
        [d('2026-03-05')],
        '/sleep-service/sleep/dailySleep',
        { date: '2026-03-05' }
    ],
    [
        'getHeartRate',
        [d('2026-03-05')],
        '/wellness-service/wellness/dailyHeartRate',
        { date: '2026-03-05' }
    ],
    ['getHrv', [d('2026-03-05')], '/hrv-service/hrv/2026-03-05'],
    [
        'getMaxMetrics',
        [d('2026-03-01'), d('2026-03-07')],
        '/metrics-service/metrics/maxmet/daily/2026-03-01/2026-03-07'
    ],
    [
        'getFitnessAge',
        [d('2026-03-05')],
        '/fitnessage-service/fitnessage/v2/2026-03-05'
    ],
    [
        'getNutritionLog',
        [d('2026-03-05')],
        '/nutrition-service/food/logs/2026-03-05'
    ],
    [
        'getSpo2Acclimation',
        [d('2026-03-05')],
        '/wellness-service/wellness/daily/spo2acclimation/2026-03-05'
    ],
    [
        'getWellnessActivities',
        [d('2026-03-01'), d('2026-03-07')],
        '/wellnessactivity-service/activity/summary/range/2026-03-01/2026-03-07'
    ]
];

for (const [method, args, path, query] of single) {
    test(`personal.${method} requests ${path}`, async () => {
        const { gc, requests } = await personal(() => [200, { ok: 1 }]);
        assert.deepStrictEqual(await gc.personal[method](...args), { ok: 1 });
        assert.deepStrictEqual(requests(), [{ path, query: query || {} }]);
    });
}

const ranged = [
    ['getSteps', '/usersummary-service/stats/steps/daily'],
    ['getStress', '/usersummary-service/stats/stress/daily'],
    ['getHydration', '/usersummary-service/stats/hydration/daily'],
    ['getHrvRange', '/hrv-service/hrv/daily']
];

for (const [method, base] of ranged) {
    test(`personal.${method} requests a long range in chunks of 28 days`, async () => {
        const { gc, requests } = await personal(() => [200, [1]]);
        const result = await gc.personal[method](
            d('2026-03-01'),
            d('2026-03-30')
        );
        assert.deepStrictEqual(
            requests().map((r) => r.path),
            [`${base}/2026-03-01/2026-03-28`, `${base}/2026-03-29/2026-03-30`]
        );
        assert.deepStrictEqual(result, [1, 1]);
    });
}

const queried = [
    ['getSleepSummaries', '/sleep-service/sleep/dailySleepSummariesByDate'],
    ['getBodyBattery', '/wellness-service/wellness/bodyBattery/reports/daily']
];

for (const [method, path] of queried) {
    test(`personal.${method} sends startDate and endDate, 14 days at a time`, async () => {
        const { gc, requests } = await personal(() => [200, [1]]);
        await gc.personal[method](d('2026-03-01'), d('2026-03-20'));
        assert.deepStrictEqual(requests(), [
            { path, query: { startDate: '2026-03-01', endDate: '2026-03-14' } },
            { path, query: { startDate: '2026-03-15', endDate: '2026-03-20' } }
        ]);
    });
}

test('a day without data answers null, and a range an empty list', async () => {
    const { gc } = await personal(() => [204, '']);
    assert.strictEqual(await gc.personal.getSleep(d('2026-03-05')), null);
    assert.deepStrictEqual(
        await gc.personal.getHrvRange(d('2026-03-01'), d('2026-03-07')),
        []
    );
});

test('answers that are not lists are returned one per chunk', async () => {
    const { gc } = await personal(() => [200, { summaries: [] }]);
    const result = await gc.personal.getSleepSummaries(
        d('2026-03-01'),
        d('2026-03-20')
    );
    assert.deepStrictEqual(result, [{ summaries: [] }, { summaries: [] }]);
});

test('personal.getDailySummaries joins the days of every chunk', async () => {
    const { gc, requests } = await personal(() => [
        200,
        { data: [{ day: 1 }, { day: 2 }] }
    ]);
    const days = await gc.personal.getDailySummaries(
        d('2026-03-01'),
        d('2026-03-20')
    );
    assert.strictEqual(days.length, 4);
    assert.deepStrictEqual(requests(), [
        {
            path: '/usersummary-service/v2/dailysummaries',
            query: { startDate: '2026-03-01', endDate: '2026-03-14' }
        },
        {
            path: '/usersummary-service/v2/dailysummaries',
            query: { startDate: '2026-03-15', endDate: '2026-03-20' }
        }
    ]);
});

test('gc.personal refuses to run without a Personal API key', async () => {
    const gc = new GarminConnect({ username: 'u', password: 'p' });
    await assert.rejects(gc.personal.getSettings(), /Personal API key/);
});

// ---- a flaky token service ----

test('the key exchange is tried again after a 5xx', async () => {
    let n = 0;
    const { gc, tokens } = fake({
        exchange: () => (++n < 3 ? [504, ''] : [200, jwt(inHours(24))])
    });
    gc.client.personalTokenRetryDelayMs = 0;
    await gc.loginWithApiKey('k');
    assert.strictEqual(tokens().length, 3);
    assert.ok(gc.client.oauth2Token.access_token);
});

test('the key exchange gives up after three attempts', async () => {
    const { gc, tokens } = fake({ exchange: () => [504, ''] });
    gc.client.personalTokenRetryDelayMs = 0;
    await assert.rejects(gc.loginWithApiKey('k'), /504/);
    assert.strictEqual(tokens().length, 3);
});

test('a wrong key is not retried', async () => {
    const { gc, tokens } = fake({ exchange: () => [401, ''] });
    gc.client.personalTokenRetryDelayMs = 0;
    await assert.rejects(gc.loginWithApiKey('bad'));
    assert.strictEqual(tokens().length, 1);
});

test('a connection failure is retried, and its error does not hold the key', async () => {
    const SECRET = 'GCDC_very-secret-key';
    const { gc, tokens } = fake({
        exchange: (config) => {
            const error = new Error('read ECONNRESET');
            Object.assign(error, {
                isAxiosError: true,
                code: 'ECONNRESET',
                config,
                request: { headers: config.headers }
            });
            throw error;
        }
    });
    gc.client.personalTokenRetryDelayMs = 0;
    let caught;
    try {
        await gc.loginWithApiKey(SECRET);
    } catch (error) {
        caught = error;
    }
    assert.ok(caught, 'should reject');
    assert.strictEqual(tokens().length, 3);
    assert.match(caught.message, /ECONNRESET/);
    assert.strictEqual(caught.config, undefined);
    assert.strictEqual(caught.request, undefined);
    assert.ok(
        !JSON.stringify(caught, Object.getOwnPropertyNames(caught)).includes(
            SECRET
        )
    );
});
