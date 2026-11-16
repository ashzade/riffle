import { RestAPIMeta } from "./types.js";
const currTimestamp = () => Math.floor(Date.now() / 1e3);
const expiryThreshold = 5;
async function getFetch() {
  if (globalThis.fetch) {
    return {
      fetch,
      Headers
    };
  } else {
    return import("cross-fetch").then((d) => ({
      fetch: d.default,
      Headers: d.Headers
    }));
  }
}
const OpenverseClient = ({
  baseUrl = "https://api.openverse.engineering/",
  credentials
} = {}) => {
  let apiToken = null;
  const apiTokenMutex = {
    requesting: false
  };
  let tokenExpiry = null;
  const normalisedBaseUrl = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  const baseRequest = async (endpoint, { headers, ...req }) => {
    let [method, url] = endpoint.split(" ");
    const endpointMeta = RestAPIMeta[endpoint];
    const params = "params" in req ? { ...req.params } : {};
    endpointMeta.pathParams.forEach((param) => {
      url = url.replace(`:${param}`, params[param]);
      delete params[param];
    });
    const { fetch: fetch2, Headers: Headers2 } = await getFetch();
    const finalHeaders = new Headers2(headers);
    if (!finalHeaders.has("content-type")) {
      finalHeaders.set("content-type", endpointMeta.contentType);
    }
    const requestConfig = {
      method,
      headers: finalHeaders
    };
    if (method === "POST") {
      if (finalHeaders.get("content-type") == "application/json") {
        requestConfig["body"] = JSON.stringify(params);
      } else {
        const form = new FormData();
        Object.keys(params).forEach((key) => {
          form.set(key, params[key]);
        });
        requestConfig["body"] = form;
      }
    } else {
      const search = new URLSearchParams(params);
      if (search.size != 0) {
        url = `${url}?${search}`;
      }
    }
    const fullUrl = `${normalisedBaseUrl}${url}`;
    const response = await fetch2(fullUrl, requestConfig);
    const body = endpointMeta.jsonResponse ? await response.json() : response.body;
    return {
      body,
      meta: {
        headers: response.headers,
        status: response.status,
        url: fullUrl,
        request: requestConfig
      }
    };
  };
  const cannotProceedWithoutToken = () => credentials && (!(apiToken && tokenExpiry) || tokenExpiry <= currTimestamp());
  const shouldTriggerTokenRefresh = () => credentials && !apiTokenMutex.requesting && (!(apiToken && tokenExpiry) || tokenExpiry - expiryThreshold < currTimestamp());
  const refreshApiToken = async () => {
    apiTokenMutex.requesting = true;
    try {
      const tokenResponse = await baseRequest(
        "POST v1/auth_tokens/token/",
        {
          params: {
            grant_type: "client_credentials",
            client_id: credentials.clientId,
            client_secret: credentials.clientSecret
          }
        }
      );
      tokenExpiry = currTimestamp() + tokenResponse.body.expires_in;
      apiToken = tokenResponse.body;
    } catch (e) {
      console.error("[openverse-api-client]: Token refresh failed!", e);
    }
    apiTokenMutex.requesting = false;
  };
  const awaitApiToken = async () => {
    while (apiTokenMutex.requesting) {
      await new Promise((res) => setTimeout(res, 300));
    }
  };
  const getAuthHeaders = async (headers) => {
    if (!credentials) {
      return new Headers(headers);
    }
    if (shouldTriggerTokenRefresh()) {
      refreshApiToken();
    }
    if (cannotProceedWithoutToken()) {
      await awaitApiToken();
    }
    const withAuth = new Headers(headers);
    withAuth.append(
      "Authorization",
      `Bearer ${apiToken.access_token}`
    );
    return withAuth;
  };
  const request = async (endpoint, req) => {
    const authHeaders = await getAuthHeaders(req?.headers ?? {});
    return baseRequest(endpoint, {
      ...req ?? {},
      headers: authHeaders
    });
  };
  return request;
};
export {
  OpenverseClient,
  expiryThreshold
};
//# sourceMappingURL=client.mjs.map
