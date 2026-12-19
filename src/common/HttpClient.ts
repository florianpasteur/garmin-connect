import axios, {
    AxiosInstance,
    AxiosRequestConfig,
    AxiosResponse,
    RawAxiosRequestHeaders
} from 'axios';
import _ from 'lodash';
import { DateTime } from 'luxon';
import OAuth from 'oauth-1.0a';
import qs from 'qs';
import { UrlClass } from '../garmin/UrlClass';
import {
    IOauth1,
    IOauth1Consumer,
    IOauth1Token,
    IOauth2Token,
    LoginOptions
} from '../garmin/types';
const crypto = require('crypto');

const USER_AGENT_CONNECTMOBILE = 'com.garmin.android.apps.connectmobile';

// Mobile SSO client id — must pair with the Android OAuth consumer key from S3.
const MOBILE_CLIENT_ID = 'GCM_ANDROID_DARK';
// The mobile SSO endpoints run in a WebView and expect browser-like headers.
const SSO_USER_AGENT =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const SSO_PAGE_HEADERS = {
    'User-Agent': SSO_USER_AGENT,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Dest': 'document'
};
const SSO_WIDGET_HEADERS = {
    'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9'
};
// responseStatus.type values returned by the mobile SSO API.
const SSO_SUCCESSFUL = 'SUCCESSFUL';
const SSO_MFA_REQUIRED = 'MFA_REQUIRED';

interface ISSOResponse {
    serviceURL: string | null;
    serviceTicketId: string | null;
    responseStatus: {
        type: string;
        message: string;
        httpStatus: string;
    };
    customerMfaInfo?: {
        email?: string | null;
        phoneNumber?: string | null;
        mfaLastMethodUsed?: string | null;
        defaultMfaMethod?: string | null;
    } | null;
}

const OAUTH_CONSUMER_URL =
    'https://thegarth.s3.amazonaws.com/oauth_consumer.json';

export class HttpClient {
    client: AxiosInstance;
    url: UrlClass;
    oauth1Token: IOauth1Token | undefined;
    oauth2Token: IOauth2Token | undefined;
    OAUTH_CONSUMER: IOauth1Consumer | undefined;
    // The token refresh in progress, shared by every request that needs it.
    private pendingRefresh: Promise<void> | undefined;
    // The Personal API key, when signed in with one instead of a password.
    personalApiKey: string | undefined;
    /** Wait before the first new attempt at the key exchange, in milliseconds */
    personalTokenRetryDelayMs = 500;
    // Minimal in-memory cookie jar. Garmin's SSO carries the login session in
    // cookies, and the MFA verify step requires the same session that received
    // the challenge. axios does not persist cookies on its own, so we replay
    // them between requests via the interceptors below.
    private cookies: Record<string, string> = {};

    constructor(url: UrlClass) {
        this.url = url;
        this.client = axios.create();
        this.client.interceptors.response.use(
            (response) => {
                this.storeCookies(response.headers?.['set-cookie']);
                return response;
            },
            (error) => {
                this.storeCookies(error?.response?.headers?.['set-cookie']);
                return Promise.reject(error);
            }
        );
        this.client.interceptors.response.use(
            (response) => response,
            async (error) => {
                const originalRequest = error.config;
                // Auto Refresh token
                if (this.canRefreshAndRetry(error)) {
                    originalRequest._retry = true;
                    await this.refreshOauth2TokenOnce();
                    originalRequest.headers.Authorization = `Bearer ${
                        this.oauth2Token!.access_token
                    }`;
                    return this.client(originalRequest);
                }
                if (axios.isAxiosError(error)) {
                    if (error?.response) this.handleError(error?.response);
                }
                throw error;
            }
        );
        this.client.interceptors.request.use(async (config) => {
            // The key exchange authenticates with the key itself.
            if (
                this.personalApiKey &&
                config.url !== this.url.PERSONAL_API_TOKEN
            ) {
                await this.renewPersonalTokenSoon();
            }
            if (
                this.oauth2Token &&
                config.url !== this.url.PERSONAL_API_TOKEN
            ) {
                config.headers.Authorization =
                    'Bearer ' + this.oauth2Token.access_token;
            }
            const cookieHeader = this.getCookieHeader();
            if (cookieHeader) {
                config.headers.Cookie = cookieHeader;
            }
            return config;
        });
    }

    private storeCookies(setCookie?: string[]): void {
        if (!setCookie) {
            return;
        }
        for (const entry of setCookie) {
            // "NAME=VALUE; Path=/; ..." — keep only the NAME=VALUE pair.
            const [pair] = entry.split(';');
            const idx = pair.indexOf('=');
            if (idx <= 0) {
                continue;
            }
            const name = pair.slice(0, idx).trim();
            const value = pair.slice(idx + 1).trim();
            this.cookies[name] = value;
        }
    }

    private getCookieHeader(): string {
        return Object.entries(this.cookies)
            .map(([name, value]) => `${name}=${value}`)
            .join('; ');
    }

    async fetchOauthConsumer() {
        const response = await axios.get(OAUTH_CONSUMER_URL);
        this.OAUTH_CONSUMER = {
            key: response.data.consumer_key,
            secret: response.data.consumer_secret
        };
    }

    async checkTokenVaild() {
        if (this.oauth2Token) {
            if (this.oauth2Token.expires_at < DateTime.now().toSeconds()) {
                console.error('Token expired!');
                await this.refreshOauth2Token();
            }
        }
    }

    async get<T>(url: string, config?: AxiosRequestConfig<any>): Promise<T> {
        const response = await this.client.get<T>(url, config);
        return response?.data;
    }

    async post<T, R = any>(
        url: string,
        data: R,
        config?: AxiosRequestConfig<any>
    ): Promise<T> {
        const response = await this.client.post<T>(url, data, config);
        return response?.data;
    }

    async put<T, R = any>(
        url: string,
        data: R,
        config?: AxiosRequestConfig<any>
    ): Promise<T> {
        const response = await this.client.put<T>(url, data, config);
        return response?.data;
    }

    async delete<T>(url: string, config?: AxiosRequestConfig<any>): Promise<T> {
        const response = await this.client.post<T>(url, null, {
            ...config,
            headers: {
                ...config?.headers,
                'X-Http-Method-Override': 'DELETE'
            }
        });
        return response?.data;
    }

    /**
     * Sends a real `DELETE`, for services that reject the method override
     * that `delete` uses
     */
    async deleteRequest<T>(
        url: string,
        config?: AxiosRequestConfig<any>
    ): Promise<T> {
        const response = await this.client.delete<T>(url, config);
        return response?.data;
    }

    async patch<T>(
        url: string,
        data: unknown,
        config?: AxiosRequestConfig<any>
    ): Promise<T> {
        const response = await this.client.post<T>(url, data, {
            ...config,
            headers: {
                ...config?.headers,
                'X-Http-Method-Override': 'PATCH'
            }
        });
        return response?.data;
    }

    setCommonHeader(headers: RawAxiosRequestHeaders): void {
        _.each(headers, (headerValue, key) => {
            this.client.defaults.headers.common[key] = headerValue;
        });
    }

    handleError(response: AxiosResponse): void {
        this.handleHttpError(response);
    }

    handleHttpError(response: AxiosResponse): void {
        const { status, statusText } = response;
        const msg = `ERROR: (${status}), ${statusText}`;
        console.error(msg);
        if (status === 429) {
            throw Object.assign(new Error(msg), { response });
        }
        throw new Error(msg);
    }

    /**
     * Login to Garmin Connect
     * @param username
     * @param password
     * @param options - optional login options, e.g. an `mfaHandler` for 2FA accounts
     * @returns {Promise<HttpClient>}
     */
    async login(
        username: string,
        password: string,
        options?: LoginOptions
    ): Promise<HttpClient> {
        await this.fetchOauthConsumer();
        let ticket: string;
        let loginUrl: string;
        try {
            // Get a service ticket via the mobile SSO API (handles MFA if required).
            ticket = await this.getLoginTicket(username, password, options);
            loginUrl = this.url.MOBILE_SERVICE_URL;
        } catch (error) {
            if (!this.isRateLimitedLoginError(error)) {
                throw error;
            }
            const widgetTicket = await this.getWidgetLoginTicket(
                username,
                password
            );
            ticket = widgetTicket.ticket;
            loginUrl = widgetTicket.loginUrl;
        }
        // Exchange the ticket for an OAuth1 token...
        const oauth1 = await this.getOauth1Token(ticket, loginUrl);
        // ...then exchange OAuth1 for the OAuth2 token used by the API.
        await this.exchange(oauth1);
        return this;
    }

    /**
     * Signs in with a Personal API key, created in the Garmin Connect settings.
     * The key is exchanged for an access token that lasts 24 hours, and is
     * exchanged again when that one runs out. There is no OAuth1 token.
     * @param key - The Personal API key
     */
    async loginWithApiKey(key: string): Promise<HttpClient> {
        const trimmed = key?.trim();
        if (!trimmed) {
            throw new Error('Missing Personal API key');
        }
        this.url.usePersonalApi();
        this.personalApiKey = trimmed;
        this.oauth1Token = undefined;
        this.oauth2Token = undefined;
        try {
            await this.exchangePersonalApiKey();
        } catch (error) {
            this.personalApiKey = undefined;
            throw error;
        }
        return this;
    }

    /** Renews the access token a minute before it runs out */
    private async renewPersonalTokenSoon(): Promise<void> {
        const expiresAt = this.oauth2Token?.expires_at;
        if (expiresAt && expiresAt - DateTime.now().toSeconds() < 60) {
            await this.refreshOauth2TokenOnce();
        }
    }

    /**
     * Trades the Personal API key for an access token. The answer is the bare
     * JWT as text, whose `exp` claim says when it runs out.
     */
    async exchangePersonalApiKey(): Promise<void> {
        const jwt = await this.requestPersonalToken();
        const accessToken = String(jwt ?? '').trim();
        const expiresAt = this.readJwtExpiry(accessToken);
        const now = DateTime.now().toSeconds();
        this.oauth2Token = {
            access_token: accessToken,
            token_type: 'Bearer',
            scope: '',
            jti: '',
            refresh_token: '',
            expires_in: Math.round(expiresAt - now),
            refresh_token_expires_in: 0,
            expires_at: expiresAt,
            refresh_token_expires_at: 0,
            last_update_date: DateTime.now().toLocal().toString(),
            expires_date: DateTime.fromSeconds(expiresAt).toLocal().toString()
        };
    }

    /**
     * Asks for the access token, trying again when Garmin's token service is
     * down (5xx) or the connection fails. The errors thrown never hold the
     * request, which would carry the key in its headers.
     */
    private async requestPersonalToken(): Promise<string> {
        const attempts = 3;
        for (let attempt = 1; ; attempt++) {
            try {
                return await this.post<string>(
                    this.url.PERSONAL_API_TOKEN,
                    null,
                    {
                        headers: {
                            Authorization: `ApiKey ${this.personalApiKey}`,
                            Accept: '*/*'
                        },
                        responseType: 'text',
                        transformResponse: (data) => data
                    }
                );
            } catch (error: any) {
                const network = axios.isAxiosError(error);
                const server = /\(5\d\d\)/.test(String(error?.message));
                if ((network || server) && attempt < attempts) {
                    await new Promise((resolve) =>
                        setTimeout(
                            resolve,
                            this.personalTokenRetryDelayMs * attempt
                        )
                    );
                    continue;
                }
                throw network
                    ? new Error(
                          `Personal API token exchange failed: ${
                              error.code || error.message
                          }`
                      )
                    : error;
            }
        }
    }

    private readJwtExpiry(jwt: string): number {
        try {
            const payload = JSON.parse(
                Buffer.from(jwt.split('.')[1], 'base64url').toString()
            );
            if (typeof payload.exp === 'number') {
                return payload.exp;
            }
        } catch (e) {
            // fall through
        }
        throw new Error(
            'The Personal API token endpoint did not return a JWT with an exp claim'
        );
    }

    private isRateLimitedLoginError(error: unknown): boolean {
        if (
            typeof error !== 'object' ||
            error === null ||
            !('response' in error)
        ) {
            return false;
        }
        const response = error.response;
        return (
            typeof response === 'object' &&
            response !== null &&
            'status' in response &&
            response.status === 429
        );
    }

    private async getWidgetLoginTicket(
        username: string,
        password: string
    ): Promise<{ ticket: string; loginUrl: string }> {
        const ssoBase = `${this.url.GARMIN_SSO_ORIGIN}/sso`;
        const embedUrl = `${ssoBase}/embed`;
        const embedParams = {
            id: 'gauth-widget',
            embedWidget: 'true',
            gauthHost: ssoBase
        };
        const signInParams = {
            ...embedParams,
            service: embedUrl,
            source: embedUrl,
            redirectAfterAccountLoginUrl: embedUrl,
            redirectAfterAccountCreationUrl: embedUrl
        };

        await this.get<string>(embedUrl, {
            params: embedParams,
            headers: SSO_WIDGET_HEADERS
        });
        const signInHtml = await this.get<string>(`${ssoBase}/signin`, {
            params: signInParams,
            headers: {
                ...SSO_WIDGET_HEADERS,
                Referer: embedUrl
            }
        });
        const csrfMatch = signInHtml.match(
            /name=["']_csrf["']\s+value=["']([^"']+)["']/i
        );
        if (!csrfMatch) {
            throw new Error('Garmin SSO widget did not provide a CSRF token');
        }

        const resultHtml = await this.post<string>(
            `${ssoBase}/signin`,
            qs.stringify({
                username,
                password,
                embed: 'true',
                _csrf: csrfMatch[1]
            }),
            {
                params: signInParams,
                headers: {
                    ...SSO_WIDGET_HEADERS,
                    Referer: `${ssoBase}/signin`,
                    'Content-Type': 'application/x-www-form-urlencoded'
                }
            }
        );
        const ticketMatch = resultHtml.match(/[?&]ticket=(ST-[^"'&\s]+)/);
        if (!ticketMatch) {
            throw new Error(
                'Garmin SSO widget did not provide a service ticket'
            );
        }
        return { ticket: ticketMatch[1], loginUrl: embedUrl };
    }

    /**
     * Obtains a login service ticket via Garmin's mobile SSO JSON API.
     *
     * This mirrors the modern Garmin Connect mobile app flow (and garth):
     * 1. GET the sign-in page to seed SSO session cookies.
     * 2. POST credentials as JSON to `/sso/mobile/api/login`.
     * 3. If the response status is MFA_REQUIRED, prompt for and verify the code.
     *
     * @see https://github.com/matin/garth/blob/main/src/garth/sso.py (login)
     *
     * @returns the `serviceTicketId` used to obtain the OAuth1 token.
     */
    private async getLoginTicket(
        username: string,
        password: string,
        options?: LoginOptions
    ): Promise<string> {
        const loginParams = {
            clientId: MOBILE_CLIENT_ID,
            locale: 'en-US',
            service: this.url.MOBILE_SERVICE_URL
        };

        // Step1: Seed SSO session cookies.
        await this.get<string>(
            `${this.url.MOBILE_SSO_SIGNIN_PAGE}?${qs.stringify({
                clientId: MOBILE_CLIENT_ID
            })}`,
            {
                headers: { ...SSO_PAGE_HEADERS, 'Sec-Fetch-Site': 'none' }
            }
        );

        // Step2: Submit credentials.
        const loginResult = await this.post<ISSOResponse>(
            `${this.url.MOBILE_API_LOGIN}?${qs.stringify(loginParams)}`,
            {
                username,
                password,
                rememberMe: false,
                captchaToken: ''
            },
            { headers: SSO_PAGE_HEADERS }
        );

        const responseType = loginResult?.responseStatus?.type;

        if (responseType === SSO_SUCCESSFUL) {
            if (!loginResult.serviceTicketId) {
                throw new Error('login failed - no service ticket returned');
            }
            return loginResult.serviceTicketId;
        }

        if (responseType === SSO_MFA_REQUIRED) {
            const mfaMethod =
                loginResult.customerMfaInfo?.mfaLastMethodUsed || 'email';
            return this.handleMFA(loginParams, mfaMethod, options);
        }

        const message = loginResult?.responseStatus?.message
            ? `: ${loginResult.responseStatus.message}`
            : '';
        throw new Error(
            `login failed (${
                responseType || 'unknown response'
            })${message}, please check username and password`
        );
    }

    /**
     * Completes the MFA challenge: prompts the caller (via `mfaHandler`) for the
     * emailed/app code, posts it to Garmin's mobile verify endpoint, and returns
     * the service ticket from the verification response.
     *
     * The SSO session cookies set during the login POST are replayed on the
     * verify POST by the cookie interceptors, so both share the same session.
     *
     * @see https://github.com/matin/garth/blob/main/src/garth/sso.py (handle_mfa)
     */
    async handleMFA(
        loginParams: Record<string, string>,
        mfaMethod: string,
        options?: LoginOptions
    ): Promise<string> {
        if (!options?.mfaHandler) {
            throw new Error('MFA required but no mfaHandler provided');
        }

        const code = (await options.mfaHandler()).trim();

        const verifyResult = await this.post<ISSOResponse>(
            `${this.url.MOBILE_API_VERIFY_MFA}?${qs.stringify(loginParams)}`,
            {
                mfaMethod,
                mfaVerificationCode: code,
                rememberMyBrowser: false,
                reconsentList: [],
                mfaSetup: false
            },
            { headers: SSO_PAGE_HEADERS }
        );

        if (verifyResult?.responseStatus?.type !== SSO_SUCCESSFUL) {
            const message = verifyResult?.responseStatus?.message
                ? `: ${verifyResult.responseStatus.message}`
                : '';
            throw new Error(`login failed after MFA${message}`);
        }
        if (!verifyResult.serviceTicketId) {
            throw new Error(
                'login failed after MFA - no service ticket returned'
            );
        }
        return verifyResult.serviceTicketId;
    }

    /**
     * A request is worth retrying when it failed with a 401 for the first time
     * and there is a token to refresh (or a refresh already running). The OAuth
     * requests are excluded: the refresh depends on them, so waiting for it
     * would deadlock.
     */
    private canRefreshAndRetry(error: any): boolean {
        const request = error?.config;
        return (
            error?.response?.status === 401 &&
            !!request &&
            !request._retry &&
            !request.url?.startsWith(this.url.OAUTH_URL) &&
            request.url !== this.url.PERSONAL_API_TOKEN &&
            !!(this.oauth2Token || this.pendingRefresh)
        );
    }

    private refreshOauth2TokenOnce(): Promise<void> {
        if (!this.pendingRefresh) {
            const done = () => {
                this.pendingRefresh = undefined;
            };
            this.pendingRefresh = this.refreshOauth2Token().then(
                done,
                (error) => {
                    done();
                    throw error;
                }
            );
        }
        return this.pendingRefresh;
    }

    async refreshOauth2Token() {
        if (this.personalApiKey) {
            await this.exchangePersonalApiKey();
            return;
        }
        if (!this.OAUTH_CONSUMER) {
            await this.fetchOauthConsumer();
        }
        if (!this.oauth2Token || !this.oauth1Token) {
            throw new Error('No Oauth2Token or Oauth1Token');
        }
        const oauth1 = {
            oauth: this.getOauthClient(this.OAUTH_CONSUMER!),
            token: this.oauth1Token
        };
        await this.exchange(oauth1);
        console.log('Oauth2 token refreshed!');
    }

    async getOauth1Token(
        ticket: string,
        loginUrl = this.url.MOBILE_SERVICE_URL
    ): Promise<IOauth1> {
        if (!this.OAUTH_CONSUMER) {
            throw new Error('No OAUTH_CONSUMER');
        }
        const params = {
            ticket,
            'login-url': loginUrl,
            'accepts-mfa-tokens': true
        };
        const url = `${this.url.OAUTH_URL}/preauthorized?${qs.stringify(
            params
        )}`;

        const oauth = this.getOauthClient(this.OAUTH_CONSUMER);

        const step4RequestData = {
            url: url,
            method: 'GET'
        };
        const headers = oauth.toHeader(oauth.authorize(step4RequestData));
        // console.log('getOauth1Token - headers:', headers);

        const response = await this.get<string>(url, {
            headers: {
                ...headers,
                'User-Agent': USER_AGENT_CONNECTMOBILE
            }
        });
        // console.log('getOauth1Token - response:', response);
        const token = qs.parse(response) as unknown as IOauth1Token;
        // console.log('getOauth1Token - token:', token);
        this.oauth1Token = token;
        return { token, oauth };
    }

    getOauthClient(consumer: IOauth1Consumer): OAuth {
        const oauth = new OAuth({
            consumer: consumer,
            signature_method: 'HMAC-SHA1',
            hash_function(base_string: string, key: string) {
                return crypto
                    .createHmac('sha1', key)
                    .update(base_string)
                    .digest('base64');
            }
        });
        return oauth;
    }
    //
    async exchange(oauth1: IOauth1) {
        const token = {
            key: oauth1.token.oauth_token,
            secret: oauth1.token.oauth_token_secret
        };
        // console.log('exchange - token:', token);

        const baseUrl = `${this.url.OAUTH_URL}/exchange/user/2.0`;
        const requestData = {
            url: baseUrl,
            method: 'POST',
            data: null
        };

        const step5AuthData = oauth1.oauth.authorize(requestData, token);
        // console.log('login - step5AuthData:', step5AuthData);
        const url = `${baseUrl}?${qs.stringify(step5AuthData)}`;
        // console.log('exchange - url:', url);
        // Cleared so the exchange is not sent with a Bearer header.
        const previousToken = this.oauth2Token;
        this.oauth2Token = undefined;
        try {
            const response = await this.post<IOauth2Token>(url, null, {
                headers: {
                    'User-Agent': USER_AGENT_CONNECTMOBILE,
                    'Content-Type': 'application/x-www-form-urlencoded'
                }
            });
            // console.log('exchange - response:', response);
            this.oauth2Token = this.setOauth2TokenExpiresAt(response);
        } catch (error) {
            // Keep the old token so that a later request can try again.
            this.oauth2Token = previousToken;
            throw error;
        }
        // console.log('exchange - oauth2Token:', this.oauth2Token);
    }

    setOauth2TokenExpiresAt(token: IOauth2Token): IOauth2Token {
        // human readable date
        token['last_update_date'] = DateTime.now().toLocal().toString();
        token['expires_date'] = DateTime.fromSeconds(
            DateTime.now().toSeconds() + token['expires_in']
        )
            .toLocal()
            .toString();
        // timestamp for check expired
        token['expires_at'] = DateTime.now().toSeconds() + token['expires_in'];
        token['refresh_token_expires_at'] =
            DateTime.now().toSeconds() + token['refresh_token_expires_in'];
        return token;
    }
}
