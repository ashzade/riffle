import { RestAPI } from "./types";
export interface Response<Body> {
    body: Body;
    meta: {
        headers: Headers;
        status: number;
        url: string;
        request: RequestInit;
    };
}
export interface ClientOptions {
    baseUrl?: string;
    credentials?: {
        clientId: string;
        clientSecret: string;
    };
}
export declare const expiryThreshold = 5;
type OpenverseRequestInit<T extends keyof RestAPI> = {
    headers?: HeadersInit;
} & (RestAPI[T]["params"] extends null ? {} : {
    params: RestAPI[T]["params"];
});
export type OpenverseClient = ReturnType<typeof OpenverseClient>;
export declare const OpenverseClient: ({ baseUrl, credentials, }?: ClientOptions) => <T extends keyof RestAPI>(endpoint: T, req?: OpenverseRequestInit<T> | undefined) => Promise<Response<RestAPI[T]["response"]>>;
export {};
//# sourceMappingURL=client.d.ts.map