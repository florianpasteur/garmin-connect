import { GCWorkoutId, GarminDomain, GCGearId, GCUserProfileId } from './types';
import { GCActivityId } from './types/activity';

export class UrlClass {
    private domain: GarminDomain;
    GC_MODERN: string;
    GARMIN_SSO_ORIGIN: string;
    GC_API: string;
    /** Host of the services that are not served by `GC_API`, such as dog profiles */
    GCX_API: string;
    constructor(domain: GarminDomain = 'garmin.com') {
        this.domain = domain;
        this.GC_MODERN = `https://connect.${this.domain}/modern`;
        this.GARMIN_SSO_ORIGIN = `https://sso.${this.domain}`;
        this.GC_API = `https://connectapi.${this.domain}`;
        this.GCX_API = `https://gcx.${this.domain}`;
    }
    /**
     * Points the API at the host of the Personal API. It serves the same
     * service paths as `connectapi`, but only for a Personal API key.
     */
    usePersonalApi(): void {
        this.GC_API = `https://personal.connectapi.${this.domain}`;
    }
    /** Exchanges a Personal API key for an access token */
    get PERSONAL_API_TOKEN() {
        return `${this.GC_API}/personalapitoken-service/personal-api/personal-api-key/token`;
    }
    get GARMIN_SSO() {
        return `${this.GARMIN_SSO_ORIGIN}/sso`;
    }
    get BASE_URL() {
        return `${this.GC_MODERN}/proxy`;
    }
    // Mobile SSO JSON API (used by the Garmin Connect mobile app). Login uses
    // these endpoints; they support MFA via MOBILE_API_VERIFY_MFA.
    // @see https://github.com/matin/garth/blob/main/src/garth/sso.py
    get MOBILE_SSO_SIGNIN_PAGE() {
        return `${this.GARMIN_SSO_ORIGIN}/mobile/sso/en/sign-in`;
    }
    get MOBILE_API_LOGIN() {
        return `${this.GARMIN_SSO_ORIGIN}/mobile/api/login`;
    }
    get MOBILE_API_VERIFY_MFA() {
        return `${this.GARMIN_SSO_ORIGIN}/mobile/api/mfa/verifyCode`;
    }
    // Service URL the mobile app authenticates against; also used as the
    // OAuth1 `login-url`.
    get MOBILE_SERVICE_URL() {
        return `https://mobile.integration.${this.domain}/gcm/android`;
    }
    get OAUTH_URL() {
        return `${this.GC_API}/oauth-service/oauth`;
    }
    get USER_SETTINGS() {
        return `${this.GC_API}/userprofile-service/userprofile/user-settings/`;
    }
    get USER_PROFILE() {
        return `${this.GC_API}/userprofile-service/socialProfile`;
    }
    get ACTIVITIES() {
        return `${this.GC_API}/activitylist-service/activities/search/activities`;
    }
    get ACTIVITY() {
        return `${this.GC_API}/activity-service/activity/`;
    }
    ACTIVITY_BY_ID(activityId: GCActivityId) {
        return `${this.GC_API}/activity-service/activity/${activityId}`;
    }

    ACTIVITY_IMAGE(activityId: GCActivityId) {
        return `${this.GC_API}/activity-service/activity/${activityId}/image`;
    }
    get STAT_ACTIVITIES() {
        return `${this.GC_API}/fitnessstats-service/activity`;
    }
    get DOWNLOAD_ZIP() {
        return `${this.GC_API}/download-service/files/activity/`;
    }
    get DOWNLOAD_GPX() {
        return `${this.GC_API}/download-service/export/gpx/activity/`;
    }
    get DOWNLOAD_TCX() {
        return `${this.GC_API}/download-service/export/tcx/activity/`;
    }
    get DOWNLOAD_KML() {
        return `${this.GC_API}/download-service/export/kml/activity/`;
    }
    get UPLOAD() {
        return `${this.GC_API}/upload-service/upload/`;
    }
    get IMPORT_DATA() {
        return `${this.GC_API}/modern/import-data`;
    }
    get DAILY_STEPS() {
        return `${this.GC_API}/usersummary-service/stats/steps/daily/`;
    }
    get DAILY_SLEEP() {
        return `${this.GC_API}/sleep-service/sleep/dailySleepData`;
    }
    get DAILY_WEIGHT() {
        return `${this.GC_API}/weight-service/weight/dayview`;
    }
    get UPDATE_WEIGHT() {
        return `${this.GC_API}/weight-service/user-weight`;
    }
    get DAILY_HYDRATION() {
        return `${this.GC_API}/usersummary-service/usersummary/hydration/allData`;
    }
    get HYDRATION_LOG() {
        return `${this.GC_API}/usersummary-service/usersummary/hydration/log`;
    }
    get GOLF_SCORECARD_SUMMARY() {
        return `${this.GC_API}/gcs-golfcommunity/api/v2/scorecard/summary`;
    }
    get GOLF_SCORECARD_DETAIL() {
        return `${this.GC_API}/gcs-golfcommunity/api/v2/scorecard/detail`;
    }
    get DAILY_HEART_RATE() {
        return `${this.GC_API}/wellness-service/wellness/dailyHeartRate`;
    }
    WORKOUT(id?: GCWorkoutId) {
        if (id) {
            return `${this.GC_API}/workout-service/workout/${id}`;
        }
        return `${this.GC_API}/workout-service/workout`;
    }
    get WORKOUTS() {
        return `${this.GC_API}/workout-service/workouts`;
    }

    GEAR_OF_ACTIVITY(activityId: GCActivityId) {
        return `${this.GC_API}/gear-service/gear/filterGear?activityId=${activityId}`;
    }

    /**
     * Returns URL to retrieve gear for a user that is available on a specific date if specified.
     * @param userProfilePk - User profile ID
     * @param availableGearDate - Format: YYYY-MM-DD
     */
    GEAR(userProfilePk: GCUserProfileId, availableGearDate?: string) {
        return `${
            this.GC_API
        }/gear-service/gear/filterGear?userProfilePk=${userProfilePk}${
            availableGearDate ? `&availableGearDate=${availableGearDate}` : ''
        }`;
    }

    LINK_GEAR_TO_ACTIVITY(activityId: GCActivityId, gearId: GCGearId) {
        return `${this.GC_API}/gear-service/gear/link/${gearId}/activity/${activityId}`;
    }

    UNLINK_GEAR_FROM_ACTIVITY(activityId: GCActivityId, gearId: GCGearId) {
        return `${this.GC_API}/gear-service/gear/unlink/${gearId}/activity/${activityId}`;
    }

    WORKOUTS_LIST(
        start: number = 1,
        limit: number = 999,
        myWorkoutsOnly = true,
        sharedWorkoutsOnly = false,
        orderBy = 'UPDATE_DATE',
        orderSeq: 'ASC' | 'DESC' = 'DESC',
        includeAtp = false
    ) {
        return `${this.GC_API}/workout-service/workouts?start=${start}&limit=${limit}&myWorkoutsOnly=${myWorkoutsOnly}&sharedWorkoutsOnly=${sharedWorkoutsOnly}&orderBy=${orderBy}&orderSeq=${orderSeq}&includeAtp=${includeAtp}`;
    }

    SCHEDULE_WORKOUT(workoutId: number): string {
        return `${this.GC_API}/workout-service/schedule/${workoutId}`;
    }

    get IMPORT_GPX_FILE() {
        return `${this.GC_API}/course-service/course/import`;
    }

    EXPORT_COURSE_GPX_FILE(courseId: number) {
        return `${this.GC_API}/course-service/course/gpx/${courseId}`;
    }

    get CREATE_COURSE_GPX_FILE() {
        return `${this.GC_API}/course-service/course`;
    }

    SINGLE_COURSE(courseId: number | string) {
        return `${this.GC_API}/course-service/course/${courseId}`;
    }

    get LIST_COURSES() {
        return `${this.GC_API}/web-gateway/course/owner/`;
    }

    CALENDAR_YEAR(year: number) {
        return `${this.GC_API}/calendar-service/year/${year}`;
    }

    CALENDAR_MONTH(year: number, month: number) {
        return `${this.GC_API}/calendar-service/year/${year}/month/${month}`;
    }

    CALENDAR_WEEK(
        year: number,
        month: number,
        day: number,
        firstDateOfWeek: number = 1
    ) {
        return `${this.GC_API}/calendar-service/year/${year}/month/${month}/day/${day}/start/${firstDateOfWeek}`;
    }
}
