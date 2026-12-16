import { AxiosRequestConfig } from 'axios';
import { HttpClient } from '../../common/HttpClient';
import { splitDateRange, toDateString } from '../common/DateUtils';
import { UrlClass } from '../UrlClass';

// Longest range each endpoint accepts. Longer ones are requested in chunks.
const STATS_MAX_DAYS = 28;
const SUMMARY_MAX_DAYS = 14;

/**
 * The endpoints of the Garmin Connect Personal API, which answers to a Personal
 * API key (see `GarminConnect.fromApiKey`) and reads your own data only.
 *
 * It serves a smaller set of endpoints than the password login, some under
 * other paths, so these methods take the paths of the Personal API. Responses
 * are Garmin's JSON as it is. A day without data answers `null`, or an empty
 * list for a range.
 *
 * Reach it as `GCClient.personal`.
 */
export class PersonalApi {
    constructor(private client: HttpClient, private url: UrlClass) {}

    private async request<T>(
        path: string,
        params?: AxiosRequestConfig['params']
    ): Promise<T | null> {
        if (!this.client.personalApiKey) {
            throw new Error(
                'The Personal API needs a Personal API key: sign in with GarminConnect.fromApiKey(key)'
            );
        }
        const data = await this.client.get<T | ''>(
            `${this.url.GC_API}${path}`,
            {
                params
            }
        );
        return data === '' || data === undefined ? null : data;
    }

    /**
     * Asks for a long range as consecutive chunks. Lists are joined into one,
     * other answers are returned one per chunk.
     */
    private async ranged<T>(
        start: Date,
        end: Date,
        maxDays: number,
        request: (start: string, end: string) => Promise<unknown>
    ): Promise<T[]> {
        const joined: unknown[] = [];
        for (const range of splitDateRange(start, end, maxDays)) {
            const result = await request(range.start, range.end);
            if (Array.isArray(result)) {
                joined.push(...result);
            } else if (result !== null) {
                joined.push(result);
            }
        }
        return joined as T[];
    }

    /** Display preferences, time zone and units of the user */
    getSettings<T = any>() {
        return this.request<T>('/userprofile-service/userprofile/settings');
    }

    /** Heart rate zones, per sport */
    getHeartRateZones<T = any>() {
        return this.request<T>('/biometric-service/heartRateZones/v2');
    }

    /** Weigh-ins from `start` to `end`, every one of them */
    getWeight<T = any>(start: Date, end: Date) {
        return this.request<T>(
            `/weight-service/weight/range/${toDateString(start)}/${toDateString(
                end
            )}`,
            { includeAll: true }
        );
    }

    /** Weight goals in effect between `start` and `end` */
    getWeightGoals<T = any>(start: Date, end: Date) {
        return this.request<T>(
            `/goal-service/goal/user/effective/weightgoal/${toDateString(
                start
            )}/${toDateString(end)}`
        );
    }

    /** Daily step totals and goals, for any range */
    getSteps<T = any>(start: Date, end: Date) {
        return this.ranged<T>(start, end, STATS_MAX_DAYS, (from, to) =>
            this.request(`/usersummary-service/stats/steps/daily/${from}/${to}`)
        );
    }

    /** Daily stress levels, for any range */
    getStress<T = any>(start: Date, end: Date) {
        return this.ranged<T>(start, end, STATS_MAX_DAYS, (from, to) =>
            this.request(
                `/usersummary-service/stats/stress/daily/${from}/${to}`
            )
        );
    }

    /** Daily hydration totals and goals, for any range */
    getHydration<T = any>(start: Date, end: Date) {
        return this.ranged<T>(start, end, STATS_MAX_DAYS, (from, to) =>
            this.request(
                `/usersummary-service/stats/hydration/daily/${from}/${to}`
            )
        );
    }

    /** The daily summary of one day: steps, calories, heart rate, stress... */
    getDailySummary<T = any>(date = new Date()) {
        return this.request<T>('/usersummary-service/usersummary/daily', {
            calendarDate: toDateString(date)
        });
    }

    /** Daily summaries, one per day, for any range */
    getDailySummaries<T = any>(start: Date, end: Date) {
        return this.ranged<T>(
            start,
            end,
            SUMMARY_MAX_DAYS,
            async (from, to) => {
                // Garmin wraps the days of a chunk in `{ data: [...] }`.
                const answer = await this.request<{ data?: unknown }>(
                    '/usersummary-service/v2/dailysummaries',
                    { startDate: from, endDate: to }
                );
                return answer && Array.isArray(answer.data)
                    ? answer.data
                    : answer;
            }
        );
    }

    /** The sleep of the night that ends on `date` */
    getSleep<T = any>(date = new Date()) {
        return this.request<T>('/sleep-service/sleep/dailySleep', {
            date: toDateString(date)
        });
    }

    /** Sleep summaries, one per night, for any range */
    getSleepSummaries<T = any>(start: Date, end: Date) {
        return this.ranged<T>(start, end, SUMMARY_MAX_DAYS, (from, to) =>
            this.request('/sleep-service/sleep/dailySleepSummariesByDate', {
                startDate: from,
                endDate: to
            })
        );
    }

    /** Body battery reports, one per day, for any range */
    getBodyBattery<T = any>(start: Date, end: Date) {
        return this.ranged<T>(start, end, SUMMARY_MAX_DAYS, (from, to) =>
            this.request(
                '/wellness-service/wellness/bodyBattery/reports/daily',
                {
                    startDate: from,
                    endDate: to
                }
            )
        );
    }

    /** The heart rate through one day */
    getHeartRate<T = any>(date = new Date()) {
        return this.request<T>('/wellness-service/wellness/dailyHeartRate', {
            date: toDateString(date)
        });
    }

    /** The heart rate variability of one night */
    getHrv<T = any>(date = new Date()) {
        return this.request<T>(`/hrv-service/hrv/${toDateString(date)}`);
    }

    /** Heart rate variability, one entry per night */
    getHrvRange<T = any>(start: Date, end: Date) {
        return this.ranged<T>(start, end, STATS_MAX_DAYS, (from, to) =>
            this.request(`/hrv-service/hrv/daily/${from}/${to}`)
        );
    }

    /** Max MET (VO2 max) estimates from `start` to `end` */
    getMaxMetrics<T = any>(start: Date, end: Date) {
        return this.request<T>(
            `/metrics-service/metrics/maxmet/daily/${toDateString(
                start
            )}/${toDateString(end)}`
        );
    }

    /** The fitness age of one day */
    getFitnessAge<T = any>(date = new Date()) {
        return this.request<T>(
            `/fitnessage-service/fitnessage/v2/${toDateString(date)}`
        );
    }

    /** The meals logged on one day */
    getNutritionLog<T = any>(date = new Date()) {
        return this.request<T>(
            `/nutrition-service/food/logs/${toDateString(date)}`
        );
    }

    /** Acclimation to altitude, from the pulse oximeter, of one day */
    getSpo2Acclimation<T = any>(date = new Date()) {
        return this.request<T>(
            `/wellness-service/wellness/daily/spo2acclimation/${toDateString(
                date
            )}`
        );
    }

    /** Totals of the wellness activities from `start` to `end` */
    getWellnessActivities<T = any>(start: Date, end: Date) {
        return this.request<T>(
            `/wellnessactivity-service/activity/summary/range/${toDateString(
                start
            )}/${toDateString(end)}`
        );
    }
}
