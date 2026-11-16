const RestAPIMeta = Object.freeze({
  "POST v1/auth_tokens/register/": {
    contentType: "application/json",
    pathParams: [],
    jsonResponse: true
  },
  "POST v1/auth_tokens/token/": {
    contentType: "application/x-www-form-urlencoded",
    pathParams: [],
    jsonResponse: true
  },
  "GET v1/rate_limit/": {
    contentType: "application/json",
    pathParams: [],
    jsonResponse: true
  },
  "GET v1/images/stats/": {
    contentType: "application/json",
    pathParams: [],
    jsonResponse: true
  },
  "GET v1/audio/stats/": {
    contentType: "application/json",
    pathParams: [],
    jsonResponse: true
  },
  "GET v1/images/": {
    contentType: "application/json",
    pathParams: [],
    jsonResponse: true
  },
  "GET v1/audio/": {
    contentType: "application/json",
    pathParams: [],
    jsonResponse: true
  },
  "GET v1/images/:identifier/": {
    contentType: "application/json",
    pathParams: ["identifier"],
    jsonResponse: true
  },
  "GET v1/audio/:identifier/": {
    contentType: "application/json",
    pathParams: ["identifier"],
    jsonResponse: true
  },
  "GET v1/images/:identifier/related/": {
    contentType: "application/json",
    pathParams: ["identifier"],
    jsonResponse: true
  },
  "GET v1/audio/:identifier/related/": {
    contentType: "application/json",
    pathParams: ["identifier"],
    jsonResponse: true
  },
  "GET v1/images/:identifier/thumb/": {
    contentType: "application/json",
    pathParams: ["identifier"],
    jsonResponse: false
  },
  "GET v1/audio/:identifier/thumb/": {
    contentType: "application/json",
    pathParams: ["identifier"],
    jsonResponse: false
  },
  "GET v1/audio/:identifier/waveform/": {
    contentType: "application/json",
    pathParams: ["identifier"],
    jsonResponse: true
  },
  "GET v1/images/oembed": {
    contentType: "application/json",
    pathParams: [],
    jsonResponse: true
  }
});
export {
  RestAPIMeta
};
//# sourceMappingURL=types.mjs.map
