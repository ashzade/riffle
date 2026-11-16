export interface AudioDetail {
    id: string;
    title: string | null;
    indexed_on: string;
    foreign_landing_url: string | null;
    url: string | null;
    creator: string | null;
    creator_url: string | null;
    license: string;
    license_version: string | null;
    license_url: string | null;
    provider: string | null;
    source: string | null;
    category: string | null;
    filesize: string | null;
    filetype: string | null;
    tags: Array<Tag> | null;
    attribution: string;
    fields_matched: Array<string> | null;
    mature: boolean;
    thumbnail: string;
    detail_url: string;
    related_url: string;
    audio_set: AudioSet | null;
    duration: number | null;
    bit_rate: number | null;
    sample_rate: number | null;
    waveform: string;
    peaks: Array<number> | null;
    alt_files: Record<string, any> | null;
    genres: Array<string> | null;
}
export interface SourceStats {
    source_name: string;
    display_name: string;
    source_url: string;
    media_count: number;
    logo_url: string;
}
export interface Union {
}
export interface Tag {
    name: string;
    accuracy?: number | null;
}
export interface ImageDetail {
    id: string;
    title: string | null;
    indexed_on: string;
    foreign_landing_url: string | null;
    url: string | null;
    creator: string | null;
    creator_url: string | null;
    license: string;
    license_version: string | null;
    license_url: string | null;
    provider: string | null;
    source: string | null;
    category: string | null;
    filesize: string | null;
    filetype: string | null;
    tags: Array<Tag> | null;
    attribution: string;
    fields_matched: Array<string> | null;
    mature: boolean;
    thumbnail: string;
    detail_url: string;
    related_url: string;
    height: number | null;
    width: number | null;
}
export interface AudioSet {
    title: string | null;
    foreign_landing_url: string | null;
    creator: string | null;
    creator_url: string | null;
    url: string | null;
    filesize: number | null;
    filetype: number | null;
}
export interface RestAPI {
    "POST v1/auth_tokens/register/": {
        params: {
            name: string;
            description: string;
            email: string;
        };
        response: {
            name: string;
            client_id: string;
            client_secret: string;
        };
    };
    "POST v1/auth_tokens/token/": {
        params: {
            grant_type: 'client_credentials';
            client_id: string;
            client_secret: string;
        };
        response: {
            access_token: string;
            scope: string;
            expires_in: number;
            token_type: string;
        };
    };
    "GET v1/rate_limit/": {
        params: {};
        response: {
            requests_this_minute: number | null;
            requests_today: number | null;
            rate_limit_model: 'standard' | 'enhanced';
            verified: boolean;
        };
    };
    "GET v1/images/stats/": {
        params: null;
        response: Array<SourceStats>;
    };
    "GET v1/audio/stats/": {
        params: null;
        response: Array<SourceStats>;
    };
    "GET v1/images/": {
        params: Union;
        response: {
            result_count: number;
            page_count: number;
            page_size: number;
            page: number;
            results: Array<ImageDetail>;
        };
    };
    "GET v1/audio/": {
        params: Union;
        response: {
            result_count: number;
            page_count: number;
            page_size: number;
            page: number;
            results: Array<AudioDetail>;
        };
    };
    "GET v1/images/:identifier/": {
        params: {
            identifier: string;
        };
        response: ImageDetail;
    };
    "GET v1/audio/:identifier/": {
        params: {
            identifier: string;
        };
        response: AudioDetail;
    };
    "GET v1/images/:identifier/related/": {
        params: {
            identifier: string;
        };
        response: ImageDetail;
    };
    "GET v1/audio/:identifier/related/": {
        params: {
            identifier: string;
        };
        response: AudioDetail;
    };
    "GET v1/images/:identifier/thumb/": {
        params: {
            identifier: string;
            full_size?: boolean;
            compressed?: boolean;
        };
        response: ReadableStream;
    };
    "GET v1/audio/:identifier/thumb/": {
        params: {
            identifier: string;
            full_size?: boolean;
            compressed?: boolean;
        };
        response: ReadableStream;
    };
    "GET v1/audio/:identifier/waveform/": {
        params: {
            identifier: string;
        };
        response: {
            len: number;
            points: Array<number>;
        };
    };
    "GET v1/images/oembed": {
        params: {
            url: string;
        };
        response: {
            version: string;
            type: string;
            width: number;
            height: number;
            title: string | null;
            author_name: string | null;
            author_url: string | null;
            license_url: string;
        };
    };
}
export declare const RestAPIMeta: Readonly<{
    readonly "POST v1/auth_tokens/register/": {
        readonly contentType: "application/json";
        readonly pathParams: readonly [];
        readonly jsonResponse: true;
    };
    readonly "POST v1/auth_tokens/token/": {
        readonly contentType: "application/x-www-form-urlencoded";
        readonly pathParams: readonly [];
        readonly jsonResponse: true;
    };
    readonly "GET v1/rate_limit/": {
        readonly contentType: "application/json";
        readonly pathParams: readonly [];
        readonly jsonResponse: true;
    };
    readonly "GET v1/images/stats/": {
        readonly contentType: "application/json";
        readonly pathParams: readonly [];
        readonly jsonResponse: true;
    };
    readonly "GET v1/audio/stats/": {
        readonly contentType: "application/json";
        readonly pathParams: readonly [];
        readonly jsonResponse: true;
    };
    readonly "GET v1/images/": {
        readonly contentType: "application/json";
        readonly pathParams: readonly [];
        readonly jsonResponse: true;
    };
    readonly "GET v1/audio/": {
        readonly contentType: "application/json";
        readonly pathParams: readonly [];
        readonly jsonResponse: true;
    };
    readonly "GET v1/images/:identifier/": {
        readonly contentType: "application/json";
        readonly pathParams: readonly ["identifier"];
        readonly jsonResponse: true;
    };
    readonly "GET v1/audio/:identifier/": {
        readonly contentType: "application/json";
        readonly pathParams: readonly ["identifier"];
        readonly jsonResponse: true;
    };
    readonly "GET v1/images/:identifier/related/": {
        readonly contentType: "application/json";
        readonly pathParams: readonly ["identifier"];
        readonly jsonResponse: true;
    };
    readonly "GET v1/audio/:identifier/related/": {
        readonly contentType: "application/json";
        readonly pathParams: readonly ["identifier"];
        readonly jsonResponse: true;
    };
    readonly "GET v1/images/:identifier/thumb/": {
        readonly contentType: "application/json";
        readonly pathParams: readonly ["identifier"];
        readonly jsonResponse: false;
    };
    readonly "GET v1/audio/:identifier/thumb/": {
        readonly contentType: "application/json";
        readonly pathParams: readonly ["identifier"];
        readonly jsonResponse: false;
    };
    readonly "GET v1/audio/:identifier/waveform/": {
        readonly contentType: "application/json";
        readonly pathParams: readonly ["identifier"];
        readonly jsonResponse: true;
    };
    readonly "GET v1/images/oembed": {
        readonly contentType: "application/json";
        readonly pathParams: readonly [];
        readonly jsonResponse: true;
    };
}>;
//# sourceMappingURL=types.d.ts.map