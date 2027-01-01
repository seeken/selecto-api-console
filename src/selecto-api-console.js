(function (global) {
  "use strict";

  const MAX_RELATION_DEPTH = 4;
  const TEMPORAL_TYPES = new Set(["date", "datetime", "naive_datetime", "utc_datetime", "epoch_datetime"]);
  const NUMERIC_TYPES = new Set(["integer", "decimal", "float", "number"]);
  const CURL_AUTH_MODES = new Set(["basic", "bearer", "cookie", "none"]);
  const QUERY_RESPONSE_FORMATS = [
    {id: "json", label: "JSON", mediaType: "application/json", extension: "json"},
    {id: "csv", label: "CSV", mediaType: "text/csv", extension: "csv"},
    {id: "tsv", label: "TSV", mediaType: "text/tab-separated-values", extension: "tsv"},
    {id: "xlsx", label: "Excel (XLSX)", mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", extension: "xlsx"},
  ];
  const DATE_SHORTCUTS = [
    ["Days", "today", "Today"],
    ["Days", "yesterday", "Yesterday"],
    ["Days", "tomorrow", "Tomorrow"],
    ["Weeks", "this_week", "This Week"],
    ["Weeks", "last_week", "Last Week"],
    ["Weeks", "next_week", "Next Week"],
    ["Months", "this_month", "This Month"],
    ["Months", "last_month", "Last Month"],
    ["Months", "next_month", "Next Month"],
    ["Months", "mtd", "Month to Date"],
    ["Months", "mtd_all_years", "Month to Date (All Years)"],
    ["Quarters", "this_quarter", "This Quarter"],
    ["Quarters", "last_quarter", "Last Quarter"],
    ["Quarters", "next_quarter", "Next Quarter"],
    ["Quarters", "qtd", "Quarter to Date"],
    ["Quarters", "qtd_all_years", "Quarter to Date (All Years)"],
    ["Years", "this_year", "This Year"],
    ["Years", "last_year", "Last Year"],
    ["Years", "next_year", "Next Year"],
    ["Years", "ytd", "Year to Date"],
    ["Years", "ytd_all_years", "Year to Date (All Years)"],
    ["Relative periods", "last_7_days", "Last 7 Days"],
    ["Relative periods", "last_30_days", "Last 30 Days"],
    ["Relative periods", "last_90_days", "Last 90 Days"],
    ["Relative periods", "next_7_days", "Next 7 Days"],
    ["Relative periods", "next_30_days", "Next 30 Days"],
  ];

  const AS_OF_QUICK_PICKS = [
    ["yesterday", "Yesterday", "yesterday"], ["week", "End of last week", "end_of_last_week"],
    ["month", "End of last month", "end_of_last_month"], ["quarter", "End of last quarter", "end_of_last_quarter"], ["year", "End of last year", "end_of_last_year"],
  ];

  function asOfTokenLabel(value, resolved) {
    const pick = AS_OF_QUICK_PICKS.find(([, , token]) => token === value);
    return pick ? `${pick[1]}${resolved ? ` (${resolved})` : ""}` : "";
  }

  function asOfDay(date) {
    return `${String(date.getFullYear()).padStart(4, "0")}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  }

  function asOfQuickPick(pick, now) {
    const day = new Date(now.getTime());
    day.setHours(12, 0, 0, 0);
    if (pick === "yesterday") day.setDate(day.getDate() - 1);
    // Calendar weeks start on Monday; the previous week ends on Sunday.
    else if (pick === "week") day.setDate(day.getDate() - ((day.getDay() + 6) % 7) - 1);
    else if (pick === "month") day.setDate(0);
    else if (pick === "quarter") day.setMonth(Math.floor(day.getMonth() / 3) * 3, 0);
    else if (pick === "year") day.setMonth(0, 0);
    else throw new Error("Unknown As of quick pick.");
    return asOfDay(day);
  }

  function asOfPickerParts(value) {
    if (!value) return {day: "", time: "", offset: ""};
    try { global.SelectoCanonicalClient.assertAsOf(value); } catch { return null; }
    // Keep fractional seconds and offset-free legacy timestamps verbatim in text.
    const parts = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}:\d{2})(Z|[+-]\d{2}:\d{2}))?$/.exec(value);
    return parts ? {day: parts[1], time: parts[2] || "", offset: parts[3] || ""} : null;
  }

  function asOfBrowserOffset(day, time) {
    const [year, month, date] = day.split("-").map(Number), [hour, minute, second] = time.split(":").map(Number);
    const local = new Date(0);
    local.setFullYear(year, month - 1, date); local.setHours(hour || 0, minute || 0, second || 0, 0);
    const minutes = -local.getTimezoneOffset(), absolute = Math.abs(minutes);
    return `${minutes < 0 ? "-" : "+"}${String(Math.floor(absolute / 60)).padStart(2, "0")}:${String(absolute % 60).padStart(2, "0")}`;
  }

  function asOfSummary(value) {
    if (!value) return "As of today (real clock)";
    if (asOfTokenLabel(value)) return `As of ${asOfTokenLabel(value)}`;
    try { global.SelectoCanonicalClient.assertAsOf(value); } catch { return `As of ${value} (invalid ISO date or timestamp)`; }
    const [day, time] = value.split("T"), [year, month, date] = day.split("-").map(Number);
    const calendar = new Date(0); calendar.setUTCFullYear(year, month - 1, date);
    const words = new Intl.DateTimeFormat("en-GB", {day: "numeric", month: "short", year: "numeric", timeZone: "UTC", ...(time ? {} : {weekday: "short"})})
      .format(calendar).replace(/,/g, "");
    if (!time) return `As of ${words}`;
    const clock = /^(\d{2}:\d{2}:\d{2}(?:\.\d+)?)(Z|[+-]\d{2}:\d{2})?$/.exec(time);
    const readable = clock[1].replace(/:00$/, ""), offset = clock[2] === "Z" ? "UTC" : (clock[2] || "").replace("-", "−");
    return `As of ${words}, ${readable}${offset ? ` ${offset}` : ""}`;
  }

  function normalizeAPIBase(value, fallback) {
    const candidate = String(value || fallback || "/api/v1/selecto").replace(/\/+$/, "");
    if (global.SelectoCanonicalClient) {try {global.SelectoCanonicalClient.safePath(candidate);} catch {throw new Error("The API console requires an absolute same-origin API path.");}}
    const invalidSegment = candidate.split("/").some((segment) => {
      try {
        const decoded = decodeURIComponent(segment);
        return decoded === "." || decoded === "..";
      } catch (_error) {
        return true;
      }
    });
    if (!/^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]+$/.test(candidate) || candidate.includes("//") || invalidSegment) {
      throw new Error("The API console requires an absolute same-origin API path.");
    }
    return candidate;
  }

  function requestPayloadFromLocation(locationLike) {
    const hash = String(locationLike && locationLike.hash || "").replace(/^#/, "");
    if (!hash) return null;
    const encoded = new URLSearchParams(hash).get("request");
    if (encoded === null) return null;
    let payload;
    try {
      payload = global.SelectoCanonicalClient ? global.SelectoCanonicalClient.parseStrictJSON(encoded, {maxBytes: 65536}) : JSON.parse(encoded);
    } catch (error) {
      throw new Error(`The Explorer request in this URL is not valid JSON: ${error.message}`);
    }
    if (!isPlainObject(payload)) throw new Error("The Explorer request in this URL must be a JSON object.");
    if (payload.format === "selecto.root-predicate-state") {
      const part = hash.split("&").find((part) => new URLSearchParams(part).has("request"));
      const originalEncoded = part.slice(part.indexOf("=") + 1).replace(/\+/g,"%20");
      return global.SelectoExplorerClient.decodeRootPredicateState(originalEncoded);
    }
    return payload;
  }

  function nestedError(message, reason) {
    return global.SelectoCanonicalClient.markNestedDetailRefusal(new Error(message), reason);
  }

  function setNestedRefusal(target, error) {
    if (!target) return;
    const refusal = global.SelectoCanonicalClient?.nestedDetailRefusal(error);
    if (refusal) {
      target.dataset.selectoRefusalReason = refusal.reason;
      target.dataset.selectoRefusalFamily = refusal.family;
    } else {
      delete target.dataset.selectoRefusalReason;
      delete target.dataset.selectoRefusalFamily;
    }
  }

  function nestedStateFromLocation(locationLike) {
    const slots = new URLSearchParams(String(locationLike && locationLike.hash || "").replace(/^#/, ""));
    const values = slots.getAll("nested_request");
    if (!values.length) return null;
    if (values.length !== 1 || slots.has("request") || [...slots.keys()].some(key => key !== "nested_request")) {
      throw nestedError("Nested URL state requires exactly one isolated nested_request slot.", values.length !== 1 ? "duplicate-state-slot" : "invalid-nested-state");
    }
    return {raw: values[0], state: global.SelectoExplorerClient.decodeNestedDetailState(values[0])};
  }

  function normalizeCurlAuth(value, fallback) {
    const candidate = String(value || fallback || "cookie").trim().toLowerCase();
    if (!CURL_AUTH_MODES.has(candidate)) {
      throw new Error("The API console cURL authentication mode must be basic, bearer, cookie, or none.");
    }
    return candidate;
  }

  function curlAuthConfiguration(mode) {
    if (mode === "basic") {
      return {
        args: ["  --basic", "  --user 'YOUR_USERNAME:YOUR_PASSWORD'"],
        help: "Replace the username and password placeholders with your credentials. cURL sends them using HTTP Basic authentication over HTTPS.",
      };
    }
    if (mode === "bearer") {
      return {
        args: ["  --header 'Authorization: Bearer YOUR_SIGNET_WARRANT'"],
        help: "Replace YOUR_SIGNET_WARRANT with a short-lived Signet warrant or bearer token. Never store warrants in scripts or URLs.",
      };
    }
    if (mode === "none") {
      return {
        args: [],
        help: "This host does not add authentication credentials to generated cURL commands.",
      };
    }
    return {
      args: ["  --cookie 'YOUR_SESSION_COOKIE'", "  --header 'X-CSRF-Token: YOUR_CSRF_TOKEN'"],
      help: "The browser uses your current authenticated session. Supply the corresponding session cookie and a CSRF token from the console page when running cURL separately.",
    };
  }

  function standaloneOption(name) {
    if (typeof global.location === "undefined") return "";
    return new URLSearchParams(global.location.search || "").get(name) || "";
  }

  function discoverQueryResponseFormats(openapi, queryPath) {
    const content = openapi && openapi.paths && openapi.paths[queryPath]
      && openapi.paths[queryPath].post && openapi.paths[queryPath].post.responses
      && openapi.paths[queryPath].post.responses[200]
      && openapi.paths[queryPath].post.responses[200].content || {};
    const advertised = QUERY_RESPONSE_FORMATS.filter((format) => Object.prototype.hasOwnProperty.call(content, format.mediaType));
    return advertised.length ? advertised.map((format) => Object.assign({}, format))
      : [Object.assign({}, QUERY_RESPONSE_FORMATS[0])];
  }

  // Resolve only local OpenAPI references; never fetch a schema-supplied URL.
  function schemaParts(openapi, schema, seen = new Set()) {
    if (!isPlainObject(schema) || seen.has(schema)) return [];
    seen.add(schema);
    const parts = [schema];
    if (typeof schema.$ref === "string" && schema.$ref.startsWith("#/")) {
      const target = schema.$ref.slice(2).split("/").reduce((value, key) => value?.[key.replace(/~1/g, "/").replace(/~0/g, "~")], openapi);
      parts.push(...schemaParts(openapi, target, seen));
    }
    for (const key of ["allOf", "anyOf", "oneOf"]) {
      for (const item of schema[key] || []) parts.push(...schemaParts(openapi, item, seen));
    }
    return parts;
  }

  // The resource GET's date_format values, from its OpenAPI query parameter:
  // {values, defaultValue}; no values when the API does not offer it.
  function discoverResourceDateFormats(openapi, resourcePath) {
    const paths = openapi && isPlainObject(openapi.paths) ? openapi.paths : {};
    const operations = Object.values(paths).map((pathSpec) => pathSpec && pathSpec.get).filter(isPlainObject);
    const operation = (paths[resourcePath] && paths[resourcePath].get)
      || operations.find((item) => ["getResource", "getCustomerResourceVersion"].includes(item.operationId));
    const parameters = [
      ...(paths[resourcePath] && Array.isArray(paths[resourcePath].parameters) ? paths[resourcePath].parameters : []),
      ...(operation && Array.isArray(operation.parameters) ? operation.parameters : []),
    ];
    const parameter = parameters.find((item) => isPlainObject(item) && item.in === "query" && item.name === "date_format");
    const schema = parameter && isPlainObject(parameter.schema) ? parameter.schema : {};
    const values = Array.isArray(schema.enum)
      ? schema.enum.filter((value) => typeof value === "string" && /^[a-z0-9_]+$/.test(value)) : [];
    return {values, defaultValue: values.includes(schema.default) ? schema.default : ""};
  }

  // Names for the date formats a resource GET may advertise; others show their own name.
  const DATE_FORMAT_LABELS = {
    iso8601: "ISO 8601",
    rfc3339_millis: "RFC 3339 with milliseconds",
    epoch_seconds: "Seconds since 1970",
    epoch_milliseconds: "Milliseconds since 1970",
  };
  function dateFormatLabel(value) {
    return DATE_FORMAT_LABELS[value] || value;
  }

  function downloadFilename(contentDisposition, fallback) {
    const match = String(contentDisposition || "").match(/(?:^|;)\s*filename="([^"]+)"/i);
    const candidate = match ? match[1] : String(fallback || "query-download");
    const basename = candidate.split(/[\\/]/).pop()
      .replace(/[^A-Za-z0-9._ ()-]+/g, "-").trim();
    return basename && basename !== "." && basename !== ".." && !basename.includes("..")
      ? basename : "query-download";
  }

  function suggestedDownloadFilename(domainName, extension) {
    const stem = String(domainName || "selecto").toLowerCase()
      .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "selecto";
    return `${stem}-query.${extension}`;
  }

  function validateDownloadFilename(value, format) {
    if (!format || format.id === "json") return {value: "", error: ""};
    const filename = String(value || "").trim();
    const extension = `.${format.extension}`;
    const safe = filename.length <= 160
      && /^[A-Za-z0-9][A-Za-z0-9._ ()-]*$/.test(filename)
      && !filename.includes("..")
      && filename.toLowerCase().endsWith(extension.toLowerCase());
    return safe
      ? {value: filename, error: ""}
      : {value: filename, error: `Filename must be a safe name ending in ${extension}.`};
  }

  function initialSurfaceTab(access) {
    const surfaces = [["query", access.read], ["writes", access.write], ["actions", access.action]];
    const available = surfaces.find(([, allowed]) => allowed);
    return available ? available[0] : "domain";
  }

  function pathWithDownloadFilename(path, filename) {
    return `${path}${path.includes("?") ? "&" : "?"}filename=${encodeURIComponent(filename)}`;
  }

  function safeResourcePathTemplate(value, base) {
    const template = String(value || "");
    if (!template.startsWith(`${base}/`) || (template.match(/\{id\}/g) || []).length !== 1) return "";
    try {
      normalizeAPIBase(template.replace("{id}", "1"));
      return template;
    } catch (_error) {
      return "";
    }
  }

  function resourceRequestPath(template, id, fields, dateFormat) {
    const resourceId = String(id || "").trim();
    if (!template || !resourceId) return "";
    const path = template.replace("{id}", encodeURIComponent(resourceId));
    const selected = Array.from(new Set((fields || []).map((field) => String(field || "").trim()).filter(Boolean)));
    const query = [];
    if (selected.length) query.push(`fields=${selected.map(encodeURIComponent).join(",")}`);
    if (dateFormat) query.push(`date_format=${encodeURIComponent(dateFormat)}`);
    return query.length ? `${path}?${query.join("&")}` : path;
  }

  // Domain v3 puts the target, key mapping and label on the association itself.
  function associationTarget(association) {
    return association?.to ?? association?.queryable;
  }

  function explorerComponents(domain) {
    const legacy = domain?.components || {};
    const explorer = domain?.annotations?.explorer?.components;
    if (!explorer) return legacy;
    return {
      ...legacy, ...explorer,
      filter_picker_hidden_paths: [...new Set([
        ...(legacy.filter_picker_hidden_paths || []), ...(explorer.filter_picker_hidden_paths || []),
      ])],
    };
  }

  function fieldTraversesMany(domain, path) {
    const segments = String(path || "").split(".").filter(Boolean);
    if (segments.length < 2) return false;
    const schemas = domain && domain.schemas || {};
    let relation = domain && domain.source || {};
    for (const segment of segments.slice(0, -1)) {
      const association = relation && relation.associations && relation.associations[segment];
      if (!association) return false;
      if (associationIsMany(association, schemas)) return true;
      relation = schemas[associationTarget(association)] || {};
    }
    return false;
  }

  async function discoverCanonicalAPI(base, fetchJSON) {
    const normalizedBase = normalizeAPIBase(base);
    let manifest;
    try { manifest = await fetchJSON(`${normalizedBase}/`); }
    catch (error) {
      // Some canonical hosts publish the base itself without a slash alias.
      // Retry only an absent route; authentication and server errors must surface.
      if (error.status !== 404) throw error;
      manifest = await fetchJSON(normalizedBase);
    }
    const routes = Array.isArray(manifest.routes) ? manifest.routes : [];
    const route = (operation, fallback) => {
      const match = routes.find((item) => item && item.operation_id === operation && String(item.path || "").startsWith("/"));
      if (!match) return fallback;
      try {
        return normalizeAPIBase(match.path);
      } catch (_error) {
        return fallback;
      }
    };
    const domainPath = route("getDomain", `${normalizedBase}/domain`);
    const describeRoute = routes.find((item) => item
      && item.operation_id === "describeDomain"
      && String(item.method || "GET").toUpperCase() === "GET"
      && String(item.path || "").startsWith("/"));
    const describePath = describeRoute ? route("describeDomain", normalizedBase) : "";
    const openapiPath = route("getOpenApi", `${normalizedBase}/openapi.json`);
    const queryPath = route("queryDomain", `${normalizedBase}/query`);
    const writePath = route("writeDomain", `${normalizedBase}/write`);
    // getResource is the canonical resource read; getCustomerResourceVersion
    // is the customer API's earlier name for the same route.
    const resourceRoute = ["getResource", "getCustomerResourceVersion"]
      .map((operationId) => routes.find((item) => item
        && item.operation_id === operationId
        && String(item.method || "GET").toUpperCase() === "GET"))
      .find(Boolean);
    const resourcePath = safeResourcePathTemplate(
      resourceRoute && resourceRoute.path, normalizedBase,
    );
    const actionRoute = routes.find((item) => item && item.operation_id === "executeAction");
    let actionPath = `${normalizedBase}/actions/{action}`;
    if (actionRoute && typeof actionRoute.path === "string" && actionRoute.path.endsWith("/actions/{action}")) {
      const prefix = actionRoute.path.slice(0, -"/{action}".length);
      try {
        normalizeAPIBase(prefix);
        actionPath = actionRoute.path;
      } catch (_error) {
        // Keep the same-origin fallback.
      }
    }
    const previewRoute = routes.find((item) => item && item.operation_id === "previewAction");
    let previewActionPath = "";
    if (previewRoute && typeof previewRoute.path === "string" && previewRoute.path.endsWith("/actions/{action}/preview")) {
      const prefix = previewRoute.path.slice(0, -"/{action}/preview".length);
      try {
        normalizeAPIBase(prefix);
        previewActionPath = previewRoute.path;
      } catch (_error) {
        previewActionPath = "";
      }
    }
    const lookupRoute = routes.find((item) => item
      && item.operation_id === "lookupDomain"
      && String(item.method || "POST").toUpperCase() === "POST"
      && String(item.path || "").startsWith("/"));
    const lookupPath = lookupRoute ? route("lookupDomain", "") : "";
    let domain = null;
    let description = null;
    let sourceKind = "domain";
    let openapi;
    if (describePath) {
      const [rawDescription, openapiDoc] = await Promise.all([fetchJSON(describePath), fetchJSON(openapiPath)]);
      description = global.SelectoCanonicalClient
        ? global.SelectoCanonicalClient.assertDescription(rawDescription, manifest?.domain?.fingerprint)
        : (rawDescription && rawDescription.ok === true && isPlainObject(rawDescription.data) ? rawDescription.data : rawDescription);
      openapi = openapiDoc;
      sourceKind = "description";
    } else {
      const [domainDoc, openapiDoc] = await Promise.all([fetchJSON(domainPath), fetchJSON(openapiPath)]);
      domain = domainDoc;
      openapi = openapiDoc;
    }
    let access;
    if (sourceKind === "description") {
      // Caller-scoped descriptions govern capabilities strictly: read-only warrants
      // omit writes and actions, so those surfaces stay disabled.
      access = {
        read: true,
        write: Boolean(description.writes && typeof description.writes === "object" && Object.keys(description.writes).length > 0),
        action: Array.isArray(description.actions) && description.actions.length > 0,
        importer: false,
      };
    } else {
      const advertisedAccess = manifest && manifest.access && typeof manifest.access === "object"
        ? manifest.access : {};
      access = {
        read: advertisedAccess.read !== false,
        write: advertisedAccess.write !== false,
        action: advertisedAccess.action !== false,
        importer: advertisedAccess.importer === true,
      };
    }
    const queryResponseFormats = discoverQueryResponseFormats(openapi, queryPath);
    const resourceDateFormats = discoverResourceDateFormats(openapi, resourcePath);
    return {base: normalizedBase, manifest, domain, description, describePath, sourceKind, openapi, queryPath, resourcePath, writePath, lookupPath, actionPath, previewActionPath, access, queryResponseFormats, resourceDateFormats};
  }

  function humanize(value) {
    return String(value || "")
      .replace(/\./g, " · ")
      .replace(/_/g, " ")
      .replace(/\b\w/g, (letter) => letter.toUpperCase());
  }

  function compareSemanticFields(left, right) {
    const options = {numeric: true, sensitivity: "base"};
    const labelOrder = String(left.label || "").localeCompare(String(right.label || ""), undefined, options);
    return labelOrder || String(left.path || "").localeCompare(String(right.path || ""), undefined, options);
  }

  function relationshipLabel(path, joins) {
    const segments = String(path || "").split(".").filter(Boolean);
    let prefix = "";
    return segments.map((segment) => {
      prefix = prefix ? `${prefix}.${segment}` : segment;
      const join = joins[prefix] || joins[segment] || {};
      return join.name || humanize(segment);
    }).join(" · ");
  }

  function fieldSection(path, leafLabel, joins) {
    const prefix = path.split(".").slice(0, -1).join(".");
    const groupKey = prefix.split(".")[0];
    return {
      leafLabel,
      relation: prefix || "Root",
      groupKey,
      groupLabel: groupKey ? relationshipLabel(groupKey, joins) : "",
    };
  }

  function fieldGroups(fields, rootLabel) {
    const groups = new Map();
    fields.forEach((field) => {
      const key = field.groupKey || "";
      if (!groups.has(key)) groups.set(key, {label: field.groupLabel || rootLabel, fields: []});
      groups.get(key).fields.push(field);
    });
    return [...groups].sort(([a, left], [b, right]) =>
      !a ? -1 : !b ? 1 : left.label.localeCompare(right.label));
  }

  const PICK_TONE_COUNT = 8;

  // Tones follow pick order: the nth distinct field gets tone n, so neighbours
  // never share a colour and no colour repeats until all eight are in use. A
  // field picked twice keeps one tone, shared with its available-list entry.
  function pickTones(paths) {
    const tones = new Map();
    for (const path of paths || []) {
      if (path && !tones.has(path)) tones.set(path, tones.size % PICK_TONE_COUNT);
    }
    return tones;
  }

  function markPicked(node, path, tones) {
    node.classList.add("sac-is-picked", `sac-pick-tone-${tones.get(path) ?? 0}`);
  }

  function fieldSignature(field) {
    return `${field.path} - ${field.type}`;
  }

  function relationFields(relation, schemas, joins, prefix, depth, schemaStack, output, filterOnly) {
    if (!relation || depth > MAX_RELATION_DEPTH) return;
    const columns = relation.columns || {};
    const withheld = new Set([...(relation.hidden_fields || []), ...(relation.redact_fields || [])]);
    const declared = Array.isArray(relation.fields) ? relation.fields : Object.keys(columns);
    declared.slice().sort().forEach((name) => {
      const column = columns[name] || {};
      if (column.internal || column.hidden || column.redacted || column.write_only
          || (column.selectable === false) !== filterOnly || withheld.has(name)) return;
      const path = prefix ? `${prefix}.${name}` : name;
      const fieldLabel = column.label || humanize(name);
      output.push({
        path,
        name,
        label: prefix ? `${relationshipLabel(prefix, joins)}: ${fieldLabel}` : fieldLabel,
        ...fieldSection(path, fieldLabel, joins),
        type: String(column.type || "string").toLowerCase(),
        filterable: fieldRoleAllowed(column, "filter"),
        sortable: fieldRoleAllowed(column, "sort"),
      });
    });

    const associations = relation.associations || {};
    Object.keys(associations).sort().forEach((name) => {
      const association = associations[name] || {};
      if (association.hidden) return;
      const queryable = associationTarget(association);
      const schema = queryable && schemas[queryable];
      if (!schema || schemaStack.includes(queryable)) return;
      const path = prefix ? `${prefix}.${name}` : name;
      relationFields(
        schema,
        schemas,
        association.label ? {...joins, [path]: {name: association.label}} : joins,
        path,
        depth + 1,
        schemaStack.concat(queryable),
        output, filterOnly
      );
    });
  }

  function collectFields(domain, filterOnly = false) {
    const output = [];
    relationFields(
      domain && domain.source,
      (domain && domain.schemas) || {},
      (domain && domain.joins) || {},
      "", 0, [], output, filterOnly
    );
    const source = domain && domain.source || {};
    // Identifiers users know (client or account numbers) stay visible only
    // when the domain lists them in components.picker_visible_id_paths.
    const visible = new Set(explorerComponents(domain).picker_visible_id_paths || []);
    const referenceKeys = new Set();
    Object.values(source.associations || {}).forEach((association) => {
      const keys = association?.on ? Object.keys(association.on) : [association?.owner_key];
      for (const key of keys) if (key && key !== (source.primary_key || "id")) referenceKeys.add(key);
    });
    const starKeys = new Set();
    Object.entries(domain && domain.joins || {}).forEach(([path, join]) => {
      if (!join || join.type !== "star_dimension") return;
      const parent = path.split(".").slice(0, -1).join(".");
      starKeys.add(parent ? `${parent}.${join.dimension_key}` : join.dimension_key);
    });
    output.forEach((field) => {
      const segments = field.path.split(".");
      const name = segments.at(-1);
      const root = segments.length === 1;
      field.pickerHidden = !visible.has(field.path) && (
        starKeys.has(field.path)
        || (root && referenceKeys.has(name))
        || ((name === "id" || name.endsWith("_id"))
          && !(root && name === (source.primary_key || "id")))
      );
    });
    const withheld = new Set([...(domain?.hidden_paths || []), ...(domain && domain.redact_fields || []), ...(source.redact_fields || []), ...(source.hidden_fields || [])]);
    return output.filter(field => !field.path.split(".").some((_, index, parts) =>
      withheld.has(parts.slice(0, index + 1).join(".")))).sort(compareSemanticFields);
  }

  function descriptionAssociationMaps(description) {
    const joins = {};
    const manyPaths = new Set();
    (Array.isArray(description?.associations) ? description.associations : []).forEach((assoc) => {
      if (!assoc || typeof assoc.path !== "string" || !assoc.path) return;
      joins[assoc.path] = {name: assoc.label || humanize(assoc.path), cardinality: assoc.cardinality};
      if (assoc.cardinality === "many") manyPaths.add(assoc.path);
    });
    return {joins, manyPaths};
  }

  function collectFieldsFromDescription(description) {
    const {joins} = descriptionAssociationMaps(description);
    const output = [];
    (Array.isArray(description?.fields) ? description.fields : []).forEach((field) => {
      if (!field || typeof field.path !== "string" || !field.path) return;
      const segments = field.path.split(".");
      const name = segments.at(-1);
      const prefix = segments.slice(0, -1).join(".");
      const rawLabel = typeof field.label === "string" && field.label.trim() ? field.label.trim() : "";
      const leafLabel = rawLabel && rawLabel !== field.path ? rawLabel : humanize(name);
      const choices = Array.isArray(field.choices)
        ? field.choices.map((choice) => ({value: String(choice.value), label: String(choice.label ?? choice.value)}))
        : null;
      output.push({
        path: field.path,
        name,
        label: prefix ? `${relationshipLabel(prefix, joins)}: ${leafLabel}` : leafLabel,
        ...fieldSection(field.path, leafLabel, joins),
        type: String(field.type || "string").toLowerCase(),
        selectable: field.select !== false,
        filterable: Array.isArray(field.filter) && field.filter.length > 0,
        sortable: Boolean(field.sort),
        advertisedOperators: Array.isArray(field.filter) ? field.filter.slice() : null,
        pickerHidden: false,
        ...(choices ? {filterChoices: choices} : {}),
      });
    });
    return output.sort(compareSemanticFields);
  }

  function descriptionWriteContract(description) {
    const rawWrites = description && isPlainObject(description.writes) ? description.writes : null;
    if (!rawWrites) return {operations: {}, fields: {}};
    const operations = {};
    const fields = {};
    const ensureField = (name) => (fields[name] || (fields[name] = {insertable: false, updatable: false, required: false, requiredFor: new Set()}));
    ["insert", "update", "upsert", "delete"].forEach((op) => {
      const spec = rawWrites[op];
      if (!spec || typeof spec !== "object") return;
      operations[op] = {
        enabled: true,
        bulk: Boolean(spec.bulk),
        returning: Array.isArray(spec.returning) ? spec.returning.slice() : [],
        conflict_targets: Array.isArray(spec.conflict_targets) ? spec.conflict_targets : [],
        row_revision: spec.row_revision || null,
      };
      const isInsert = op === "insert" || op === "upsert";
      (Array.isArray(spec.fields) ? spec.fields : []).forEach((name) => {
        if (typeof name !== "string" || !name) return;
        const entry = ensureField(name);
        if (isInsert) entry.insertable = true;
        else if (op === "update") entry.updatable = true;
      });
      (Array.isArray(spec.required) ? spec.required : []).forEach((name) => {
        if (typeof name !== "string" || !name) return;
        const entry = ensureField(name);
        if (isInsert) entry.insertable = true;
        entry.required = true;
        entry.requiredFor.add(op);
      });
    });
    return {operations, fields};
  }

  function descriptionActionsCatalog(description) {
    if (!Array.isArray(description?.actions)) return [];
    return description.actions.filter((action) => action && typeof action.name === "string" && action.name).map((action) => ({
      id: action.name,
      label: action.label || humanize(action.name),
      does: action.does || "update",
      remoteWriteV1: true,
      targetsSpec: isPlainObject(action.targets) ? action.targets : null,
      returning: Array.isArray(action.returning) ? action.returning.slice() : [],
      confirmation: isPlainObject(action.confirmation) ? action.confirmation : null,
      inputs: (Array.isArray(action.inputs) ? action.inputs : []).map((input) => ({
        id: input.name,
        label: input.label || humanize(input.name),
        type: Array.isArray(input.choices) && input.choices.length ? "select"
          : (NUMERIC_TYPES.has(String(input.type || "").toLowerCase()) ? "number" : "text"),
        value_type: String(input.type || "string").toLowerCase(),
        required: Boolean(input.required),
        default: input.default,
        lookup: input.lookup || null,
        ...(Array.isArray(input.choices) ? {options: input.choices.map((c) => ({value: String(c.value), label: String(c.label ?? c.value)}))} : {}),
      })),
    }));
  }

  function collectFilterFieldsFromDescription(fields) {
    return fields.filter((field) => field.filterable !== false).sort(compareSemanticFields);
  }

  function descriptionQueryLibrary(description) {
    const mapByName = (list) => {
      const result = {};
      (Array.isArray(list) ? list : []).forEach((entry) => {
        if (!entry || typeof entry.name !== "string" || !entry.name) return;
        const params = {};
        (Array.isArray(entry.parameters) ? entry.parameters : []).forEach((param) => {
          if (param && typeof param.name === "string" && param.name) params[param.name] = param;
        });
        result[entry.name] = {
          label: entry.label || humanize(entry.name),
          description: entry.description || "",
          ...(Array.isArray(entry.parameters) ? {parameters: params} : {}),
        };
      });
      return result;
    };
    return {
      projections: mapByName(description?.projections),
      views: mapByName(description?.views),
      segments: mapByName(description?.segments),
      orderings: mapByName(description?.orderings),
    };
  }

  function collectFilterFields(domain, fields) {
    const components = explorerComponents(domain);
    const hidden = Array.isArray(components.filter_picker_hidden_paths)
      ? components.filter_picker_hidden_paths : [];
    const choices = components.filter_choices || {};
    // Fields published filterable: false are refused by the API, so they are not offered.
    const available = fields.concat(collectFields(domain, true)).filter((field) => field.filterable !== false).map((field) => {
      const spec = choices[field.path] || {};
      return {
        ...field,
        pickerHidden: Boolean(spec.picker_hidden) || hidden.some((path) =>
          path.endsWith(".") ? field.path.startsWith(path) : field.path === path),
        ...(Array.isArray(spec.choices) ? {filterChoices: spec.choices.map((choice) => ({
          value: String(choice.value), label: String(choice.label),
        }))} : {}),
      };
    });
    Object.entries(choices).forEach(([path, spec]) => {
      if (!spec || !spec.conditional || !Array.isArray(spec.choices)) return;
      const branch = available.find((field) => field.path === spec.conditional.present_field);
      available.push({
        path, label: spec.label || humanize(path), type: branch && branch.type || "integer",
        filterChoices: spec.choices.map((choice) => ({
          value: String(choice.value), label: String(choice.label),
        })),
        conditional: true, pickerHidden: Boolean(spec.picker_hidden),
      });
    });
    return available.sort(compareSemanticFields);
  }

  // Choice filters offer the choice operators their field type accepts (not_in wherever in
  // is): a boolean Yes/No choice gets equals and does not equal, never one of.
  function operatorsForField(field, advertised = []) {
    if (Array.isArray(field?.advertisedOperators)) {
      return field.advertisedOperators.slice();
    }
    if (!Array.isArray(field && field.filterChoices)) return operatorsForType(field.type, advertised);
    const accepted = new Set(operatorsForType(field.type, advertised));
    return ["eq", ...(accepted.has("on") ? ["on"] : []), "ne", "in", "not_in", "is_null", "not_null"].filter((op) =>
      accepted.has(op) || (op === "not_in" && accepted.has("in")));
  }

  // Epoch instants start on a calendar day when advertised; choices otherwise use one of.
  function initialFilterOperator(field, advertised = []) {
    if (field?.type === "epoch_datetime" && operatorsForField(field, advertised).includes("on")) return "on";
    return field && field.filterChoices && operatorsForField(field).includes("in") ? "in" : "eq";
  }

  // Explicit field roles (as the API enforces them): the first of the flags present decides,
  // and a field without any is allowed.
  const FIELD_ROLE_FLAGS = {
    filter: ["filterable", "filterable?", "query_filterable", "query_filterable?"],
    sort: ["sortable", "sortable?"],
  };
  function fieldRoleAllowed(column, role) {
    const flag = FIELD_ROLE_FLAGS[role].find((name) => Object.prototype.hasOwnProperty.call(column || {}, name));
    return flag === undefined || Boolean(column[flag]);
  }

  function associationIsMany(association, schemas) {
    if (!association || typeof association !== "object") return false;
    if (association.cardinality) return association.cardinality === "many";
    const schema = associationTarget(association) && schemas && schemas[associationTarget(association)];
    // v3 requires cardinality. Accept a single mapped key on older bridge documents too.
    const mapped = Object.values(association.on || {});
    const relatedKey = association.related_key ?? (mapped.length === 1 ? mapped[0] : undefined);
    if (!schema || typeof relatedKey !== "string") return false;
    return relatedKey !== String(schema.primary_key || "id");
  }

  function operatorsForType(type, advertised = []) {
    const common = ["eq", "ne", "in", "is_null", "not_null"];
    if (TEMPORAL_TYPES.has(type)) {
      return ["eq", ...(advertised.includes("on") ? ["on"] : []), "ne", "gt", "gte", "lt", "lte", "between", "date_shortcut", "in", "is_null", "not_null"];
    }
    if (NUMERIC_TYPES.has(type)) {
      return ["eq", "ne", "gt", "gte", "lt", "lte", "between", "in", "is_null", "not_null"];
    }
    if (type === "boolean") return ["eq", "ne", "is_null", "not_null"];
    if (["string", "text"].includes(type)) return [
      ...common, "not_in", "text_contains_ci", "starts_with_ci", "ends_with_ci",
      "text_contains", "starts_with", "ends_with",
    ];
    return common;
  }

  function writeControlKind(field) {
    const type = String(field && field.type || "string").toLowerCase();
    const column = field && field.column || {};
    if (Array.isArray(column.options) || Array.isArray(column.enum) || type === "boolean") return "select";
    if (type === "date") return "date";
    if (["datetime", "naive_datetime", "utc_datetime"].includes(type)) return "datetime-local";
    if (NUMERIC_TYPES.has(type) || type === "epoch_datetime") return "number";
    if (["json", "object", "array", "text"].includes(type)) return "textarea";
    return "text";
  }

  function writeFieldRequired(rule, operation) {
    const op = String(operation || "").toLowerCase();
    if (rule && rule.requiredFor instanceof Set) return rule.requiredFor.has(op);
    return ["insert", "upsert"].includes(op) && Boolean(rule && rule.required);
  }

  function writeRequiredValueMissing(included, value) {
    return !included || value === null || value === undefined
      || (typeof value === "string" && value.trim() === "");
  }

  function optionLabel(operator) {
    return ({
      eq: "equals",
      on: "on (period)",
      ne: "does not equal",
      text_contains_ci: "contains (ignore case)",
      starts_with_ci: "starts with (ignore case)",
      ends_with_ci: "ends with (ignore case)",
      text_contains: "contains (match case)",
      starts_with: "starts with (match case)",
      ends_with: "ends with (match case)",
      gt: "greater than / after",
      gte: "at least / on or after",
      lt: "less than / before",
      lte: "at most / on or before",
      between: "between",
      date_shortcut: "quick select",
      in: "one of",
      not_in: "not one of",
      is_null: "is empty",
      not_null: "is not empty",
    })[operator] || operator;
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function appendOptions(select, values, selected, placeholder) {
    select.replaceChildren();
    if (placeholder !== undefined) select.add(new Option(placeholder, ""));
    values.forEach((item) => {
      const value = typeof item === "string" ? item : item.value;
      const label = typeof item === "string" ? item : item.label;
      select.add(new Option(label, value, false, value === selected));
    });
  }

  function shellEscape(value) {
    return `'${String(value).replace(/'/g, `'"'"'`)}'`;
  }

  function renderValue(value) {
    if (value === null || value === undefined) return "NULL";
    if (typeof value === "object") return JSON.stringify(value);
    return String(value);
  }

  // Result columns are typed descriptors ({id, label, type, ...}) under the
  // remote query profile, or bare id strings from hosts that predate it.
  function columnId(column) {
    if (isPlainObject(column)) return String(column.id ?? column.field ?? "");
    return column === null || column === undefined ? "" : String(column);
  }

  function columnLabel(column) {
    const label = isPlainObject(column) ? column.label : undefined;
    return typeof label === "string" && label !== "" ? label : columnId(column);
  }

  function rowValue(row, column, index) {
    if (Array.isArray(row)) return row[index];
    return row && typeof row === "object" ? row[columnId(column)] : undefined;
  }

  function isPlainObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function onlyKeys(value, allowed) {
    return Object.keys(value).filter((key) => !allowed.includes(key));
  }

  const GOVERNED_WRITE_PROPERTIES = [
    "operation", "assignments", "filters", "expected_count", "returning",
    "conflict_target", "upsert_update_fields", "relationships",
    "retry_key", "row_revision",
  ];

  function generateRetryKey() {
    if (global.crypto && typeof global.crypto.randomUUID === "function") return global.crypto.randomUUID();
    return `retry-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function formatIfMatchHeader(revision) {
    const clean = String(revision || "").trim().replace(/^"(.*)"$/, "$1");
    return clean ? `"${clean.replace(/["\\]/g, "")}"` : "";
  }

  // A $ref's sibling keywords (OpenAPI 3.1), such as a property's own
  // description or x-selecto-examples, take precedence over its target's.
  function resolveSchemaRef(openapi, schema, depth = 0) {
    if (!isPlainObject(schema)) return {};
    if (depth > 8 || typeof schema.$ref !== "string") return schema;
    const match = /^#\/components\/schemas\/([^/]+)$/.exec(schema.$ref);
    const schemas = openapi && openapi.components && openapi.components.schemas;
    const target = match && isPlainObject(schemas) ? resolveSchemaRef(openapi, schemas[match[1]], depth + 1) : {};
    const siblings = Object.assign({}, schema);
    delete siblings.$ref;
    return Object.assign({}, target, siblings);
  }

  // Host-declared write properties beyond the governed contract are the write
  // request schema's other top-level properties.
  // x-selecto-operations limits one to some operations; x-selecto-examples
  // gives an example value per operation, x-selecto-example-choices
  // labelled examples of its alternative forms, and x-selecto-replaces the
  // root fields it is given instead of.
  function writeExtensionSpecs(openapi, path) {
    const operation = openapi && openapi.paths && openapi.paths[path] && openapi.paths[path].post;
    const content = operation && operation.requestBody && operation.requestBody.content;
    const body = resolveSchemaRef(openapi, content && content["application/json"]
      ? content["application/json"].schema : {$ref: "#/components/schemas/SelectoWrite"});
    const properties = isPlainObject(body.properties) ? body.properties : {};
    return Object.keys(properties).filter((name) => !GOVERNED_WRITE_PROPERTIES.includes(name)
      && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)).map((name) => {
      const schema = resolveSchemaRef(openapi, properties[name]);
      const operations = schema["x-selecto-operations"];
      const choices = schema["x-selecto-example-choices"];
      const replaces = schema["x-selecto-replaces"];
      return {
        name, schema,
        boolean: schema.type === "boolean",
        description: typeof schema.description === "string" ? schema.description : "",
        operations: Array.isArray(operations) ? operations.filter((value) => typeof value === "string") : null,
        choices: Array.isArray(choices) ? choices.filter((choice) => isPlainObject(choice)
          && typeof choice.label === "string" && choice.label && choice.value !== undefined) : [],
        replaces: Array.isArray(replaces) ? replaces.filter((value) => typeof value === "string") : [],
      };
    });
  }

  function schemaExample(openapi, schema, operation, depth = 0) {
    const resolved = resolveSchemaRef(openapi, schema);
    const examples = resolved["x-selecto-examples"];
    if (isPlainObject(examples) && examples[operation] !== undefined) return JSON.parse(JSON.stringify(examples[operation]));
    if (resolved.example !== undefined) return JSON.parse(JSON.stringify(resolved.example));
    if (depth > 6) return null;
    const alternatives = resolved.oneOf || resolved.anyOf;
    if (Array.isArray(alternatives) && alternatives.length) return schemaExample(openapi, alternatives[0], operation, depth + 1);
    if (resolved.type === "array") return [schemaExample(openapi, resolved.items, operation, depth + 1)];
    if (resolved.type === "object" || isPlainObject(resolved.properties)) {
      return Object.fromEntries(Object.keys(resolved.properties || {}).map((name) => [
        name, schemaExample(openapi, resolved.properties[name], operation, depth + 1),
      ]));
    }
    if (resolved.type === "boolean") return true;
    if (resolved.type === "integer" || resolved.type === "number") return 0;
    return resolved.type === "string" ? "" : null;
  }

  function operationHeaderSpecs(openapi, path, method = "post") {
    const pathSpec = openapi && openapi.paths && openapi.paths[path];
    if (!isPlainObject(pathSpec)) return [];
    const operation = pathSpec[String(method).toLowerCase()];
    const parameters = [
      ...(Array.isArray(pathSpec.parameters) ? pathSpec.parameters : []),
      ...(operation && Array.isArray(operation.parameters) ? operation.parameters : []),
    ];
    const byName = new Map();
    parameters.forEach((parameter) => {
      if (!isPlainObject(parameter) || parameter.in !== "header"
        || typeof parameter.name !== "string"
        || !/^[A-Za-z][A-Za-z0-9-]*$/.test(parameter.name)) return;
      byName.set(parameter.name.toLowerCase(), {
        name: parameter.name,
        required: parameter.required === true,
        description: typeof parameter.description === "string" ? parameter.description : "",
      });
    });
    return Array.from(byName.values());
  }

  function segmentParameterSpecs(library, ids) {
    const segments = (library && library.segments) || {};
    const specs = {};
    const visited = new Set();
    function visit(id) {
      if (!id || visited.has(id)) return;
      visited.add(id);
      const segment = segments[id];
      if (!segment) return;
      Object.entries(segment.parameters || {}).forEach(([name, spec]) => {
        specs[name] = spec || {};
      });
      (segment.segments || []).forEach(visit);
      (segment.segment_groups || []).forEach((group) => (group.segments || []).forEach(visit));
    }
    ids.forEach(visit);
    return specs;
  }

  // The host's extra header links (data-links): [{label, href}], each href an
  // absolute same-origin path.
  function parseHeaderLinks(value) {
    let links;
    try { links = JSON.parse(value || "[]"); } catch (_error) { return []; }
    if (!Array.isArray(links)) return [];
    return links.filter((link) => link && typeof link.label === "string" && link.label
      && typeof link.href === "string" && /^\/(?![\/\\])/.test(link.href));
  }

  const AGGREGATE_FUNCTIONS = ["count", "count_distinct", "sum", "avg", "min", "max", "true_count", "false_count", "true_percentage"];
  const AGGREGATE_LABELS = {count: "Count", count_distinct: "Distinct count", sum: "Sum", avg: "Average", min: "Minimum", max: "Maximum",
    true_count: "True count", false_count: "False count", true_percentage: "True percentage"};

  function aggregateAlias(measure) {
    return String(measure.alias || "").trim();
  }

  // A selecto.explorer-features v1 document that offers grouped aggregates.
  function usableAggregateFeatures(document) {
    return isPlainObject(document) && document.format === "selecto.explorer-features" && document.format_version === 1
      && document.profile === "remote_query.explorer.v1" && isPlainObject(document.domain)
      && typeof document.domain.fingerprint === "string" && document.domain.fingerprint.length > 0
      && typeof document.revision === "string" && document.revision.length > 0
      && Array.isArray(document.fields) && document.fields.every((field) => isPlainObject(field)
        && typeof field.id === "string" && typeof field.path === "string"
        && (field.aggregates === undefined || Array.isArray(field.aggregates) && field.aggregates.every((fn) => typeof fn === "string")))
      && isPlainObject(document.supports) && document.supports.aggregate === true;
  }

  // Every combination of `count` group positions, most detailed first, ending with the grand total ([]).
  function aggregateSetChoices(count) {
    const sets = [];
    for (let mask = (1 << count) - 1; mask >= 0; mask--) {
      const set = [];
      for (let position = 0; position < count; position++) if (mask & (1 << (count - 1 - position))) set.push(position);
      sets.push(set);
    }
    return sets.sort((left, right) => right.length - left.length);
  }

  // Whether a result row holds the group shown in `column`. A rollup row holds
  // its first `level` groups; cube and grouping-set rows name theirs.
  function aggregateRowHolds(meta, column, columns) {
    if (Array.isArray(meta.groups)) return meta.groups.includes(column.id);
    const position = columns.filter((candidate) => candidate.role === "group").findIndex((candidate) => candidate.id === column.id);
    return position >= 0 && position < meta.level;
  }

  class APIConsole {
    constructor(root, options = {}) {
      const trustedConfig = Object.assign(
        {},
        isPlainObject(global.SELECTO_API_CONSOLE_CONFIG) ? global.SELECTO_API_CONSOLE_CONFIG : {},
        isPlainObject(options) ? options : {},
      );
      this.root = root;
      this.asOfNow = trustedConfig.now || (() => new Date());
      this.asOfPickerModes = {};
      this.origin = trustedConfig.origin !== undefined ? String(trustedConfig.origin) : undefined;
      this.bearerToken = trustedConfig.bearerToken;
      this.credentials = trustedConfig.credentials || (this.origin !== undefined || this.bearerToken !== undefined ? "omit" : "same-origin");
      this.customFetch = trustedConfig.fetch;
      const usesTrustedAuth = this.origin !== undefined || this.bearerToken !== undefined;
      // Never accept ?api= from URL query parameters when a bearer token or cross-origin
      // target is configured, preventing query-string token redirection.
      this.base = usesTrustedAuth
        ? (trustedConfig.apiBase || root.dataset.apiBase || "/api/v1/selecto")
        : (trustedConfig.apiBase || root.dataset.apiBase || standaloneOption("api"));
      this.title = trustedConfig.title || root.dataset.title || standaloneOption("title") || "API Console";
      this.curlAuth = normalizeCurlAuth(
        trustedConfig.curlAuth || root.dataset.curlAuth,
        usesTrustedAuth ? "bearer" : standaloneOption("curl_auth"),
      );
      this.csrfToken = String(root.dataset.csrfToken || "");
      this.links = parseHeaderLinks(root.dataset.links);
      this.domain = null;
      this.description = null;
      this.describePath = "";
      this.sourceKind = "domain";
      this.descriptionJoins = {};
      this.descriptionManyAssociations = new Set();
      this.descriptionLibrary = {projections: {}, views: {}, segments: {}, orderings: {}};
      this.descriptionWrites = {operations: {}, fields: {}};
      this.descriptionActions = [];
      this.lookupPath = "";
      this.previewActionPath = "";
      this.manifest = null;
      this.openapi = null;
      this.periodPrecisions = new WeakMap();
      this.queryPath = `${this.base}/query`;
      this.resourcePath = "";
      this.writePath = `${this.base}/write`;
      this.actionPath = `${this.base}/actions/{action}`;
      this.access = {read: true, write: true, action: true, importer: false};
      this.queryResponseFormats = [Object.assign({}, QUERY_RESPONSE_FORMATS[0])];
      this.resourceDateFormats = {values: [], defaultValue: ""};
      this.fields = [];
      this.fieldMap = new Map();
      this.filterFields = [];
      this.filterFieldMap = new Map();
      this.availableGroupOpen = {field: new Map(), filter: new Map(), group: new Map(), measure: new Map()};
      this.availableSearch = {field: "", filter: "", group: "", measure: ""};
      this.nextSelectedFieldId = 1;
      this.postQueryFieldState = null;
      this.resourceQueryFieldState = null;
      this.state = {
        queryMethod: "post",
        resourceId: "",
        dateFormat: "",
        mode: "select",
        selectedFields: [],
        configuredField: "",
        projection: "",
        view: "",
        segments: [],
        segmentChoices: {},
        parameters: {},
        filters: [],
        orders: [],
        ordering: "",
        timezone: "",
        asOf: "",
        rowFormat: "arrays",
        responseFormat: "json",
        responseFilename: "selecto-query.json",
        subtables: [],
        limit: 100,
        offset: 0,
        rawDirty: false,
        response: null,
      };
      this.nextFilterId = 1;
      this.nextOrderId = 1;
      this.queryProfile = "flat";
      this.profileDrafts = {};
      this.pinDomains = {};
      this.nestedState = null;
      this.nextNestedFilterId = 1;
      this.writeState = {
        operation: "", assignments: {}, included: {}, filters: [],
        expectedCount: 1, returning: [], conflictTarget: [], updateFields: [],
        relationships: {}, headers: {}, extensions: {},
        retryKey: "", rowRevision: "", rowRevisionMode: "body",
        rawDirty: false,
        response: null,
      };
      this.actionState = {
        id: "", targetIds: "", inputs: {}, groups: [],
        retryKey: "", rowRevision: "", rowRevisionMode: "body", returning: [],
        rawDirty: false, response: null, preview: null,
      };
    }

    async start() {
      try {
        const discovery = await discoverCanonicalAPI(this.base, (path) => this.fetchJSON(path));
        this.base = discovery.base;
        this.manifest = discovery.manifest;
        this.domain = discovery.domain;
        this.description = discovery.description || null;
        this.describePath = discovery.describePath || "";
        this.sourceKind = discovery.sourceKind || "domain";
        if (this.sourceKind === "description") {
          const maps = descriptionAssociationMaps(this.description);
          this.descriptionJoins = maps.joins;
          this.descriptionManyAssociations = maps.manyPaths;
          this.descriptionLibrary = descriptionQueryLibrary(this.description);
          this.descriptionWrites = descriptionWriteContract(this.description);
          this.descriptionActions = descriptionActionsCatalog(this.description);
        } else {
          this.descriptionJoins = {};
          this.descriptionManyAssociations = new Set();
          this.descriptionLibrary = {projections: {}, views: {}, segments: {}, orderings: {}};
          this.descriptionWrites = {operations: {}, fields: {}};
          this.descriptionActions = [];
        }
        this.openapi = discovery.openapi;
        this.queryPath = discovery.queryPath;
        this.resourcePath = discovery.resourcePath;
        this.writePath = discovery.writePath;
        this.lookupPath = discovery.lookupPath || "";
        this.actionPath = discovery.actionPath;
        this.previewActionPath = discovery.previewActionPath || "";
        this.access = discovery.access;
        this.queryResponseFormats = discovery.queryResponseFormats;
        this.remoteMode = Array.isArray(this.manifest.profiles) && this.manifest.profiles.includes("remote_query.v1");
        const sharedTransport = {
          ...(this.customFetch ? {fetch: this.customFetch} : {}),
          ...(this.origin !== undefined ? {origin: this.origin} : {}),
          ...(this.credentials !== "same-origin" ? {credentials: this.credentials} : {}),
          ...(this.bearerToken !== undefined ? {bearerToken: this.bearerToken} : {}),
        };
        if (this.remoteMode) {
          global.SelectoCanonicalClient.assertManifest(this.manifest);
          if (this.sourceKind === "description") {
            global.SelectoCanonicalClient.assertDescription(this.description, this.manifest.domain.fingerprint);
          } else {
            global.SelectoCanonicalClient.assertDomain(this.domain, this.manifest.domain.fingerprint);
          }
          const catalogRoute = this.manifest.routes.find((route) => route.operation_id === "getDomainCatalog" && route.method === "GET");
          this.canonicalClient = global.SelectoCanonicalClient.createCanonicalClient({
            baseUrl: this.base,
            ...(catalogRoute ? {catalogPath: catalogRoute.path} : {}),
            ...sharedTransport,
            headers: () => (this.csrfToken ? {"X-CSRF-Token": this.csrfToken} : {}),
          });
          const metadataRoute = this.manifest.routes.find((route) => route.operation_id === "getExplorerMetadata" && route.method === "GET");
          if (metadataRoute) {
            this.explorerMetadata = global.SelectoExplorerClient.assertExplorerMetadata(
              await this.canonicalClient.metadata(metadataRoute.path), this.manifest, undefined, this.domain || undefined,
            );
            if (catalogRoute) {
              const catalog = await this.canonicalClient.catalog();
              const entry = catalog.domains.find((domain) => domain.id === this.explorerMetadata.domain.id);
              if (!entry) throw new Error("This domain is not in the current authenticated catalog.");
              global.SelectoExplorerClient.assertExplorerMetadata(this.explorerMetadata, this.manifest, entry);
            }
          }
          // Remote v1 results have one JSON envelope. Legacy downloads retain
          // their existing explicit bare-query mode on hosts without the profile.
          this.queryResponseFormats = [Object.assign({}, QUERY_RESPONSE_FORMATS[0])];
        }
        if (this.remoteMode) {
          const catalogRoute = this.manifest.routes.find((route) => route.operation_id === "getDomainCatalog" && route.method === "GET");
          this.explorerClient = global.SelectoExplorerClient.createExplorerClient({baseUrl:this.base,
            ...(catalogRoute ? {catalogPath:catalogRoute.path} : {}),...sharedTransport,headers:() => (this.csrfToken ? {"X-CSRF-Token":this.csrfToken} : {})});
          if (this.explorerMetadata && this.manifest.profiles.includes("remote_query.v2")) this.rootPredicateContext = await this.explorerClient.getRootPredicateContext(this.explorerMetadata.domain.id);
          if (this.manifest.routes.some(route => route.operation_id === "getNestedDetailFeatures" && route.method === "GET")) {
            try {
              const features = await this.canonicalClient.nestedDetailFeatures(this.manifest);
              this.nestedDomainId = features.domain.id;
              this.nestedDetailContext = await this.explorerClient.getNestedDetailContext(this.nestedDomainId);
            } catch (error) { this.nestedAvailabilityError = error.message; this.nestedAvailabilityRefusal = this.nestedDiscoveryFailure(error); }
          }
        }
        this.fields = this.sourceKind === "description"
          ? collectFieldsFromDescription(this.description)
          : collectFields(discovery.domain);
        this.fieldMap = new Map(this.fields.map((field) => [field.path, field]));
        this.filterFields = this.sourceKind === "description"
          ? collectFilterFieldsFromDescription(this.fields)
          : collectFilterFields(discovery.domain, this.fields);
        this.filterFieldMap = new Map(this.filterFields.map((field) => [field.path, field]));
        await this.discoverAggregates();
        this.resourceDateFormats = discovery.resourceDateFormats || {values: [], defaultValue: ""};
        this.state.responseFormat = this.queryResponseFormats[0].id;
        this.state.responseFilename = suggestedDownloadFilename(
          this.contractName(), this.responseFormat(this.state.responseFormat).extension,
        );
        this.seedState();
        const initialRequestRaw = new URLSearchParams(String(global.location.hash || "").replace(/^#/, "")).get("request");
        let initialRequest = null;
        let initialRequestError = null;
        let initialNested = null;
        try {
          initialNested = nestedStateFromLocation(global.location);
          if (!initialNested) initialRequest = requestPayloadFromLocation(global.location);
          const profile = new URLSearchParams(String(global.location.hash || "").replace(/^#/, "")).get("profile");
          if (initialRequest && profile === "aggregate" && initialRequest.format !== "selecto.explorer-query") throw new Error("Aggregates links need an Explorer query envelope.");
          if (initialRequest && initialRequest.format !== "selecto.root-predicate-state") this.loadPayloadIntoChooser(initialRequest);
        } catch (error) {
          initialRequestError = error;
          this.blockedInitialRequestText = initialRequestRaw;
          if (new URLSearchParams(String(global.location.hash || "").replace(/^#/, "")).has("nested_request")) {
            this.blockedInitialRequestText = new URLSearchParams(String(global.location.hash || "").replace(/^#/, "")).get("nested_request");
            this.nestedInitialError = error;
          }
        }
        this.render();
        if (initialRequest && this.queryProfile !== "flat") {
          this.applyQueryProfile();
          if (this.queryProfile === "aggregate") {this.renderAggregateBuilder(); this.syncAggregateRequest();}
          else this.syncNestedRequest();
        }
        if (initialNested) {
          await this.restoreNestedState(initialNested.raw);
        } else if (this.nestedInitialError) {
          this.queryProfile = "nested";
          this.nestedBlocked = true;
          this.root.querySelector("[data-sac-request]").value = this.blockedInitialRequestText || "";
          const stateEditor = this.root.querySelector("[data-sac-nested-state]");
          if (stateEditor) stateEditor.value = this.blockedInitialRequestText || "";
          this.applyQueryProfile();
          this.setImportMessage(`Nested state blocked: ${this.nestedInitialError.message}`, "error", this.nestedInitialError);
        } else if (initialRequest?.format === "selecto.root-predicate-state") {
          const raw = new URLSearchParams(String(global.location.hash || "").replace(/^#/, "")).get("request");
          await this.restoreRootState(raw);
        } else if (initialRequestError) {
          if (initialRequest || initialRequestRaw) {
            const stateEditor = this.root.querySelector("[data-sac-root-state]"); if (stateEditor) stateEditor.value = initialRequestRaw;
            const editor = this.root.querySelector("[data-sac-request]");
            editor.value = initialRequestRaw || JSON.stringify(initialRequest, null, 2);
            this.state.rawDirty = true;
            this.root.querySelector("[data-sac-edited]").hidden = false;
            this.updateCurl();
          }
          this.setImportMessage(
            `The chooser cannot represent the Explorer request: ${initialRequestError.message}` +
              (initialRequest ? " You can still run it in manual JSON mode." : ""),
            "error",
          );
        } else if (initialRequest) {
          this.setImportMessage("Query form loaded from Explorer.", "success");
        }
      } catch (error) {
        this.renderFatal(error);
      }
    }

    contractName() {
      if (this.sourceKind === "description") return (this.description && (this.description.label || this.description.name)) || "Domain";
      return (this.domain && this.domain.name) || "Domain";
    }

    contractDocument() {
      return this.sourceKind === "description" ? this.description : this.domain;
    }

    contractQueryLibrary() {
      return this.sourceKind === "description" ? this.descriptionLibrary : ((this.domain && this.domain.query_library) || {});
    }

    fieldTraversesManyPath(path) {
      if (this.sourceKind === "description") {
        const segments = String(path || "").split(".");
        let prefix = "";
        for (let i = 0; i < segments.length - 1; i++) {
          prefix = prefix ? `${prefix}.${segments[i]}` : segments[i];
          if (this.descriptionManyAssociations.has(prefix)) return true;
        }
        return false;
      }
      return fieldTraversesMany(this.domain, path);
    }

    transportFetch(url, init) {
      const baseFetch = this.customFetch || global.fetch;
      if (this.origin !== undefined || this.bearerToken !== undefined || this.credentials !== "same-origin") {
        if (global.SelectoCanonicalClient && typeof global.SelectoCanonicalClient.authenticatedFetch === "function") {
          return global.SelectoCanonicalClient.authenticatedFetch({
            fetch: baseFetch,
            origin: this.origin,
            credentials: this.credentials,
            bearerToken: this.bearerToken,
          }, this.origin)(url, init);
        }
      }
      return baseFetch(url, init);
    }

    async fetchJSON(url, options) {
      const request = Object.assign({credentials: this.credentials}, options || {});
      request.headers = Object.assign({}, options && options.headers || {});
      if (String(request.method || "GET").toUpperCase() !== "GET" && this.csrfToken) {
        request.headers["X-CSRF-Token"] = this.csrfToken;
      }
      const response = await this.transportFetch(url, request);
      const refreshedCSRF = response.headers.get("X-CSRF-Token");
      if (refreshedCSRF) this.csrfToken = refreshedCSRF;
      const text = await response.text();
      let payload;
      try {
        payload = text ? JSON.parse(text) : null;
      } catch (_error) {
        throw new Error(`${response.status} ${response.statusText}: the server did not return JSON.`);
      }
      if (!response.ok) {
        if (global.SelectoCanonicalClient && payload?.ok === false && payload.error?.code && payload.error?.details) {
          throw new global.SelectoCanonicalClient.CanonicalHttpError(response.status,global.SelectoCanonicalClient.assertError(payload));
        }
        const message = payload && payload.error && payload.error.message;
        throw new Error(message || `${response.status} ${response.statusText}`);
      }
      return payload;
    }

    seedState() {
      const pageDefault = Number(this.description?.page?.default);
      const pageMost = Number(this.description?.page?.most);
      if (Number.isInteger(pageDefault) && pageDefault > 0) {
        this.state.limit = Number.isInteger(pageMost) && pageMost > 0 ? Math.min(pageDefault, pageMost) : pageDefault;
      } else if (Number.isInteger(pageMost) && pageMost > 0) {
        this.state.limit = Math.min(this.state.limit, pageMost);
      }
      const defaults = Array.isArray(this.domain?.default_selected) ? this.domain.default_selected : [];
      const publicDefaults = defaults.filter((field) => this.fieldMap.has(field));
      if (publicDefaults.length) {
        this.state.selectedFields = publicDefaults.slice(0, 12)
          .map((path) => this.newSelectedField(path));
        return;
      }
      const primaryKey = this.domain?.source?.primary_key;
      const rootFields = this.fields.filter((field) => field.relation === "Root" && field.selectable !== false);
      const initial = [];
      if (primaryKey && this.fieldMap.has(primaryKey)) initial.push(primaryKey);
      rootFields.forEach((field) => {
        if (initial.length < 5 && !initial.includes(field.path)) initial.push(field.path);
      });
      this.state.selectedFields = initial.map((path) => this.newSelectedField(path));
    }

    newSelectedField(path) {
      const occurrence = this.state.selectedFields
        .filter((selection) => selection.field === path).length + 1;
      return {
        id: String(this.nextSelectedFieldId++),
        field: path,
        alias: occurrence > 1 ? `${path.replace(/\./g, "_")}__${occurrence}` : "",
        format: "",
      };
    }

    setQueryMethod(value) {
      const nextMethod = value === "get" && this.resourcePath ? "get" : "post";
      if (nextMethod === "get" && this.state.queryMethod !== "get") {
        this.postQueryFieldState = {
          selectedFields: this.state.selectedFields.map((selection) => ({...selection})),
          subtables: this.state.subtables.slice(),
          configuredField: this.state.configuredField,
        };
        const saved = this.resourceQueryFieldState;
        this.state.selectedFields = saved
          ? saved.selectedFields.map((selection) => ({...selection}))
          : this.state.selectedFields
              .filter((selection) => !this.fieldTraversesManyPath(selection.field))
              .map((selection) => ({...selection, alias: "", format: ""}));
        this.state.subtables = [];
        this.state.configuredField = "";
      } else if (nextMethod === "post" && this.state.queryMethod === "get") {
        this.resourceQueryFieldState = {
          selectedFields: this.state.selectedFields.map((selection) => ({...selection})),
        };
        if (this.postQueryFieldState) {
          this.state.selectedFields = this.postQueryFieldState.selectedFields
            .map((selection) => ({...selection}));
          this.state.subtables = this.postQueryFieldState.subtables.slice();
          this.state.configuredField = this.postQueryFieldState.configuredField;
        }
      }
      this.state.queryMethod = nextMethod;
      this.state.rawDirty = false;
      return nextMethod;
    }

    render() {
      this.root.innerHTML = `
        <header class="sac-header">
          <div class="sac-brand">
            <h1 data-sac-title></h1>
            <div class="sac-domain-meta"><span data-sac-domain-name></span><code data-sac-base></code></div>
          </div>
          <div class="sac-header-actions">
            <span class="sac-live"><i></i>Authenticated</span>
            <a class="sac-button sac-secondary" data-sac-domain-link>Domain JSON</a>
            <a class="sac-button sac-secondary" data-sac-openapi-link>OpenAPI</a>
            <a class="sac-button sac-secondary" data-sac-importer-link hidden>Importer</a>
            <span class="sac-header-links" data-sac-header-links hidden></span>
          </div>
        </header>
        <nav class="sac-tabs" aria-label="API console sections">
          <button type="button" class="is-active" data-sac-main-tab="query">Query</button>
          <button type="button" data-sac-main-tab="writes">Writes</button>
          <button type="button" data-sac-main-tab="actions">Actions</button>
          <button type="button" data-sac-main-tab="domain">Domain</button>
          <button type="button" data-sac-main-tab="openapi">OpenAPI</button>
        </nav>
        <div class="sac-complete-notice" role="status" data-sac-complete-notice hidden></div>
        <section data-sac-main-panel="query" class="sac-main-panel">
          <div class="sac-query-layout">
            <aside class="sac-builder">
              <section class="sac-card" data-sac-request-section data-sac-query-step hidden>
                <div class="sac-card-heading"><div><span class="sac-step"></span><h2>Request</h2></div></div>
                ${this.remoteMode || this.aggregateAdvertised ? `<div class="sac-profile-choice">
                  <label class="sac-label">Query profile<select aria-label="Query profile" data-sac-root-mode><option value="flat">${this.remoteMode ? "Flat Detail (v1)" : "Detail"}</option>${this.remoteMode ? `<option value="root" ${this.rootPredicateContext ? "" : "disabled"}>Recursive root predicates (v2)</option><option value="nested" ${this.nestedDetailContext ? "" : "disabled"}>Complete nested Detail (v1)</option>` : ""}<option value="aggregate" ${this.aggregateFeatures ? "" : "disabled"}>Aggregates (explorer v1)</option></select></label>
                  <p class="sac-help" data-sac-aggregate-availability hidden></p>
                  ${this.remoteMode ? `<p class="sac-help" data-sac-root-availability>${this.rootPredicateContext ? "Recursive root predicates available; opt in explicitly." : "Recursive root predicates unavailable on this publication."}</p>
                  <p class="sac-help" data-sac-nested-availability></p>` : ""}
                </div>` : ""}
                <fieldset class="sac-method-choice" data-sac-query-method-group hidden>
                  <legend class="sac-label">Request method</legend>
                  <label class="sac-method-option"><input type="radio" name="sac-query-method" value="post" data-sac-query-method> POST query</label>
                  <label class="sac-method-option"><input type="radio" name="sac-query-method" value="get" data-sac-query-method> GET resource</label>
                </fieldset>
                <div data-sac-domain-pin-control hidden>
                  <label class="sac-check"><input type="checkbox" data-sac-pin-domain aria-describedby="sac-domain-pin-help"> Pin to this domain version</label>
                  <p id="sac-domain-pin-help" class="sac-help" data-sac-domain-pin-help></p>
                </div>
              </section>
              <section class="sac-card" data-sac-data-card data-sac-query-step>
                <div class="sac-card-heading"><div><span class="sac-step"></span><h2 data-sac-data-heading>Choose data</h2></div></div>
                <div data-sac-detail-data>
                <div data-sac-resource-id-wrap hidden>
                  <label class="sac-label" for="sac-resource-id">Resource ID</label>
                  <input id="sac-resource-id" type="text" inputmode="numeric" placeholder="7001" data-sac-resource-id>
                  <p class="sac-help">The resource GET always returns the ID. Selected fields are added through <code>fields=</code>; choose Aggregate Version, when the domain publishes it, for the resource version and its ETag.</p>
                  <div data-sac-resource-as-of-slot></div>
                  <div data-sac-date-format-wrap hidden>
                    <label class="sac-label" for="sac-date-format">Date format</label>
                    <select id="sac-date-format" data-sac-date-format></select>
                    <p class="sac-help">Applies to every date and time field of the resource, in UTC (<code>date_format=</code>).</p>
                  </div>
                </div>
                <div data-sac-post-source>
                  <label class="sac-label" for="sac-source-mode">Query source</label>
                  <select id="sac-source-mode" data-sac-mode>
                    <option value="select">Choose fields</option>
                    <option value="projection">Named projection</option>
                    <option value="view">Named view</option>
                  </select>
                </div>
                <div data-sac-select-mode>
                  <div class="sac-selected-fields" data-sac-selected-fields></div>
                  <div class="sac-normalization" data-sac-normalization></div>
                  <label class="sac-label" for="sac-field-search">Available fields</label>
                  <input id="sac-field-search" type="search" placeholder="Search domain fields" data-sac-field-search>
                  <div class="sac-field-list" data-sac-field-list></div>
                </div>
                <div data-sac-projection-mode hidden>
                  <label class="sac-label" for="sac-projection">Projection</label>
                  <select id="sac-projection" data-sac-projection></select>
                </div>
                <div data-sac-view-mode hidden>
                  <label class="sac-label" for="sac-view">View</label>
                  <select id="sac-view" data-sac-view></select>
                  <p class="sac-help" data-sac-view-help></p>
                </div>
                </div>
                <div data-sac-aggregate-data hidden>
                  <div data-sac-aggregate-target></div>
                  <span class="sac-label">Group by</span>
                  <div class="sac-selected-fields" data-sac-group-chips></div>
                  <label class="sac-label" for="sac-group-search">Available fields</label>
                  <input id="sac-group-search" type="search" placeholder="Search groupable fields" data-sac-group-search>
                  <div class="sac-field-list" data-sac-group-list></div>
                  <span class="sac-label">Measures</span>
                  <div class="sac-selected-fields" data-sac-measure-chips></div>
                  <label class="sac-label" for="sac-measure-search">Available measures</label>
                  <input id="sac-measure-search" type="search" placeholder="Search fields and functions" data-sac-measure-search>
                  <div class="sac-field-list" data-sac-measure-list></div>
                  <p class="sac-import-message" data-kind="error" data-sac-aggregate-errors="data" role="status" aria-live="polite" hidden></p>
                </div>
              </section>
              <section class="sac-card" data-sac-post-query-card data-sac-query-step>
                <div class="sac-card-heading"><div><span class="sac-step"></span><h2>Constrain</h2></div></div>
                <div data-sac-detail-constraints>
                <div data-sac-segment-list>
                  <span class="sac-label">Named segments</span>
                  <div class="sac-segment-options" data-sac-segments></div>
                </div>
                <div class="sac-segment-groups" data-sac-segment-groups></div>
                <div class="sac-parameters" data-sac-parameters></div>
                </div>
                <div data-sac-as-of-slot></div>
                <div class="sac-filter-list" data-sac-filters></div>
                <label class="sac-label" for="sac-filter-search">Available filters</label>
                <input id="sac-filter-search" type="search" placeholder="Search filter fields" data-sac-filter-search>
                <div class="sac-field-list sac-filter-field-list" data-sac-filter-field-list></div>
                <p class="sac-import-message" data-kind="error" data-sac-aggregate-errors="constrain" role="status" aria-live="polite" hidden></p>
              </section>
              <section class="sac-card" data-sac-post-query-card data-sac-query-step>
                <div class="sac-card-heading"><div><span class="sac-step"></span><h2 data-sac-page-heading>Order & page</h2></div><button type="button" class="sac-text-button" data-sac-add-order>+ Sort</button></div>
                <div data-sac-aggregate-page hidden></div>
                <div data-sac-detail-page>
                <label class="sac-label" for="sac-ordering">Named ordering</label>
                <select id="sac-ordering" data-sac-ordering></select>
                <div class="sac-order-list" data-sac-orders></div>
                <label class="sac-label" for="sac-row-format">Result row shape</label>
                <select id="sac-row-format" data-sac-row-format>
                  <option value="arrays">Ordered arrays</option>
                  <option value="objects">JSON objects</option>
                </select>
                <p class="sac-help">The selected shape also applies to rows inside subtables.</p>
                <div class="sac-inline-controls">
                  <label>Limit<input type="number" min="0" max="1000" data-sac-limit></label>
                  <label>Offset<input type="number" min="0" data-sac-offset></label>
                  <label>Response<select data-sac-response-format></select></label>
                </div>
                <div data-sac-response-filename-wrap hidden>
                  <label class="sac-label" for="sac-response-filename">Download filename</label>
                  <input id="sac-response-filename" type="text" maxlength="160" required data-sac-response-filename>
                  <p class="sac-help" data-sac-response-filename-help></p>
                </div>
                <label class="sac-label" for="sac-timezone">Use timezone</label>
                <div class="sac-inline-controls sac-timezone-fields">
                  <input id="sac-timezone" type="text" placeholder="Database zone" aria-describedby="sac-timezone-summary sac-timezone-help" data-sac-timezone>
                  <span id="sac-timezone-summary" class="sac-as-of-summary" role="status" data-sac-timezone-summary hidden></span>
                </div>
                <p id="sac-timezone-help" class="sac-help">Optional IANA timezone for dates, times and filters. Empty uses the host default or database zone.</p>
                </div>
                <p class="sac-import-message" data-kind="error" data-sac-aggregate-errors="page" role="status" aria-live="polite" hidden></p>
              </section>
              <span class="sac-sr-only" role="status" aria-live="polite" aria-atomic="true" data-sac-chooser-status></span>
            </aside>
            <section class="sac-execution">
              <section class="sac-request-card">
                <div class="sac-card-heading">
                  <div><span class="sac-method" data-sac-query-method-badge>POST</span><code data-sac-query-path></code></div>
                  <div class="sac-compact-actions"><span class="sac-edited" data-sac-edited hidden>Manually edited</span><span data-sac-post-editor-actions><button type="button" class="sac-text-button" data-sac-load-json>Load into chooser</button><button type="button" class="sac-text-button" data-sac-reset-json>Reset JSON</button></span><button type="button" class="sac-text-button" data-sac-copy-link>Copy link</button><button type="button" class="sac-text-button" data-sac-copy-request>Copy</button></div>
                </div>
                <div class="sac-import-message" data-sac-import-message hidden></div>
                ${this.remoteMode ? `<div class="sac-root-controls">
                  <details><summary>Root predicate state</summary><label>Root predicate state<textarea aria-label="Root predicate state" data-sac-root-state spellcheck="false"></textarea></label>
                    <button type="button" data-sac-root-restore>Restore root state</button><button type="button" data-sac-root-link>Copy root state link</button>
                    <button type="button" data-sac-root-save>Save private root state</button><button type="button" data-sac-root-private>Restore private root state</button>
                  </details>
                  <details data-sac-nested-state-controls><summary>Nested Detail state</summary><label>Nested Detail state<textarea aria-label="Nested Detail state" data-sac-nested-state spellcheck="false"></textarea></label>
                    <button type="button" data-sac-nested-restore>Restore nested state</button><button type="button" data-sac-nested-link>Copy nested state link</button>
                    <button type="button" data-sac-nested-save>Save private nested state</button><button type="button" data-sac-nested-private>Restore private nested state</button>
                  </details>
                </div>` : ""}
                <section class="sac-nested-builder" data-sac-nested-builder hidden></section>
                <textarea class="sac-request-editor" spellcheck="false" aria-label="Query request" data-sac-request></textarea>
                <div class="sac-run-row"><p>All fields and identifiers are validated against the published domain.</p><button type="button" class="sac-button" data-sac-cancel-query hidden>Cancel query</button><button type="button" class="sac-button sac-primary" data-sac-run><span data-sac-run-label>Run query</span></button></div>
              </section>
              <section class="sac-response-card">
                <div class="sac-response-heading">
                  <div><h2>Response</h2><span class="sac-response-status" data-sac-response-status>Ready</span><p data-sac-page-info hidden></p><p data-sac-response-as-of hidden></p></div>
                  <div class="sac-result-tabs" role="tablist">
                    <button type="button" class="is-active" data-sac-result-tab="table">Table</button>
                    <button type="button" data-sac-result-tab="json">JSON</button>
                    <button type="button" data-sac-result-tab="curl">cURL</button>
                  </div>
                </div>
                <p class="sac-response-fingerprint sac-help" data-sac-response-fingerprint hidden></p>
                <div class="sac-page-info" data-sac-legacy-page-info hidden>
                  <span data-sac-page-text></span>
                  <button type="button" class="sac-text-button" data-sac-previous-page>← Previous page</button>
                  <button type="button" class="sac-text-button" data-sac-next-page>Next page →</button>
                </div>
                <div class="sac-empty-response" data-sac-empty-response><strong>Build a query, then run it.</strong><span>The result table and canonical JSON response will appear here.</span></div>
                <div class="sac-result-panel" data-sac-result-panel="table" hidden><div class="sac-table-wrap"><table><thead data-sac-result-head></thead><tbody data-sac-result-body></tbody></table></div></div>
                <div class="sac-result-panel" data-sac-result-panel="json" hidden><div class="sac-code-heading"><span>Canonical response</span><button type="button" class="sac-text-button" data-sac-copy-response>Copy</button></div><pre data-sac-response-json></pre></div>
                <div class="sac-result-panel" data-sac-result-panel="curl" hidden><div class="sac-code-heading"><span>Command line</span><button type="button" class="sac-text-button" data-sac-copy-curl>Copy</button></div><pre data-sac-curl></pre><p class="sac-help" data-sac-curl-auth-help></p></div>
              </section>
            </section>
          </div>
        </section>
        <section data-sac-main-panel="writes" class="sac-main-panel" hidden>
          <div class="sac-mutation-layout">
            <section class="sac-card sac-mutation-builder" data-sac-write-builder></section>
            <section class="sac-mutation-execution">
              <section class="sac-request-card">
                <div class="sac-card-heading"><div><span class="sac-method">POST</span><code data-sac-write-path></code></div><div class="sac-compact-actions"><span class="sac-edited" data-sac-write-edited hidden>Manually edited</span><button type="button" class="sac-text-button" data-sac-load-write-json>Load into write form</button><button type="button" class="sac-text-button" data-sac-reset-write-json>Reset JSON</button><button type="button" class="sac-text-button" data-sac-copy-write>Copy JSON</button></div></div>
                <div class="sac-import-message" data-sac-write-import-message hidden></div>
                <div class="sac-correctness" data-sac-write-correctness></div>
                <textarea class="sac-request-editor" spellcheck="false" aria-label="Governed write request JSON" data-sac-write-request></textarea>
                <div class="sac-code-heading"><span>cURL command</span><button type="button" class="sac-text-button" data-sac-copy-write-curl>Copy cURL</button></div>
                <pre class="sac-mutation-curl" data-sac-write-curl></pre>
                <p class="sac-help sac-curl-help" data-sac-write-curl-auth-help></p>
                <div class="sac-run-row"><p>Only operations and fields published by the governed write contract can be sent.</p><button type="button" class="sac-button sac-primary" data-sac-run-write><span>Send write</span></button></div>
              </section>
              <section class="sac-response-card sac-mutation-response"><div class="sac-response-heading"><div><h2>Response</h2><span class="sac-response-status" data-sac-write-status>Ready</span></div></div><pre data-sac-write-response>Build a valid governed write, then send it.</pre></section>
            </section>
          </div>
        </section>
        <section data-sac-main-panel="actions" class="sac-main-panel" hidden>
          <div class="sac-mutation-layout">
            <section class="sac-card sac-mutation-builder" data-sac-action-builder></section>
            <section class="sac-mutation-execution">
              <section class="sac-request-card">
                <div class="sac-card-heading"><div><span class="sac-method">POST</span><code data-sac-action-path></code></div><div class="sac-compact-actions"><span class="sac-edited" data-sac-action-edited hidden>Manually edited</span><button type="button" class="sac-text-button" data-sac-load-action-json>Load into action form</button><button type="button" class="sac-text-button" data-sac-reset-action-json>Reset JSON</button><button type="button" class="sac-text-button" data-sac-copy-action>Copy JSON</button></div></div>
                <div class="sac-import-message" data-sac-action-import-message hidden></div>
                <div class="sac-correctness" data-sac-action-correctness></div>
                <textarea class="sac-request-editor" spellcheck="false" aria-label="Governed action request JSON" data-sac-action-request></textarea>
                <div class="sac-code-heading"><span>cURL command</span><button type="button" class="sac-text-button" data-sac-copy-action-curl>Copy cURL</button></div>
                <pre class="sac-mutation-curl" data-sac-action-curl></pre>
                <p class="sac-help sac-curl-help" data-sac-action-curl-auth-help></p>
                <div class="sac-run-row"><p>Inputs and target IDs are checked locally, then governed and authorized again by the server.</p><div class="sac-run-actions"><button type="button" class="sac-button sac-secondary" data-sac-preview-action hidden><span>Preview action</span></button><button type="button" class="sac-button sac-primary" data-sac-run-action><span>Send action</span></button></div></div>
              </section>
              <section class="sac-response-card sac-mutation-response"><div class="sac-response-heading"><div><h2>Response</h2><span class="sac-response-status" data-sac-action-status>Ready</span></div></div><div class="sac-preview-summary" data-sac-action-preview-summary hidden></div><pre data-sac-action-response>Choose an action, complete its form, then send it.</pre></section>
            </section>
          </div>
        </section>
        <section data-sac-main-panel="domain" class="sac-document-panel" hidden><div class="sac-document-heading"><div><span class="sac-kicker">Discovery</span><h2>Canonical domain</h2></div><button type="button" class="sac-button sac-secondary" data-sac-copy-domain>Copy JSON</button></div><pre data-sac-domain-json></pre></section>
        <section data-sac-main-panel="openapi" class="sac-document-panel" hidden><div class="sac-document-heading"><div><span class="sac-kicker">Discovery</span><h2>OpenAPI 3.1</h2></div><button type="button" class="sac-button sac-secondary" data-sac-copy-openapi>Copy JSON</button></div><pre data-sac-openapi-json></pre></section>`;

      this.refs = {};
      this.root.querySelectorAll("[data-sac-title]").forEach((node) => (node.textContent = this.title));
      this.root.querySelector("[data-sac-domain-name]").textContent = this.contractName();
      this.root.querySelector("[data-sac-base]").textContent = this.base;
      this.root.querySelector("[data-sac-query-path]").textContent = this.queryPath;
      // The method choice appears only when the API offers resource GET.
      this.root.querySelector("[data-sac-query-method-group]").hidden = !this.resourcePath;
      this.root.querySelector("[data-sac-write-path]").textContent = this.writePath;
      this.root.querySelector("[data-sac-domain-link]").href = this.sourceKind === "description" ? this.describePath : `${this.base}/domain`;
      this.root.querySelector("[data-sac-openapi-link]").href = `${this.base}/openapi.json`;
      const importerLink = this.root.querySelector("[data-sac-importer-link]");
      importerLink.href = `${this.base}/import`;
      importerLink.hidden = !this.access.importer;
      const headerLinks = this.root.querySelector("[data-sac-header-links]");
      headerLinks.replaceChildren(...this.links.map((link) => {
        const anchor = document.createElement("a");
        anchor.className = "sac-button sac-secondary";
        anchor.href = link.href;
        anchor.textContent = link.label;
        return anchor;
      }));
      headerLinks.hidden = !this.links.length;
      const surfaceTabs = [["query", this.access.read], ["writes", this.access.write], ["actions", this.access.action]];
      for (const [name, allowed] of surfaceTabs) {
        const tab = this.root.querySelector(`[data-sac-main-tab="${name}"]`);
        if (tab) tab.hidden = !allowed;
      }
      this.root.querySelector("[data-sac-domain-json]").textContent = JSON.stringify(this.contractDocument(), null, 2);
      const completeNotice = this.root.querySelector("[data-sac-complete-notice]");
      if (completeNotice) {
        const truncated = this.sourceKind === "description" && this.description && this.description.complete === false;
        completeNotice.hidden = !truncated;
        completeNotice.textContent = truncated
          ? "This domain publishes more than 1,000 names. The caller description is truncated (complete: false); use manual JSON for omitted paths."
          : "";
      }
      this.root.querySelector("[data-sac-openapi-json]").textContent = JSON.stringify(this.openapi, null, 2);
      this.root.querySelector("[data-sac-curl-auth-help]").textContent = curlAuthConfiguration(this.curlAuth).help;
      this.root.querySelector("[data-sac-write-curl-auth-help]").textContent = curlAuthConfiguration(this.curlAuth).help;
      this.root.querySelector("[data-sac-action-curl-auth-help]").textContent = curlAuthConfiguration(this.curlAuth).help;
      appendOptions(
        this.root.querySelector("[data-sac-response-format]"),
        this.queryResponseFormats.map((format) => ({value: format.id, label: format.label})),
        this.state.responseFormat,
      );
      this.bind();
      const aggregateAvailability = this.root.querySelector("[data-sac-aggregate-availability]");
      if (aggregateAvailability) {
        aggregateAvailability.textContent = this.aggregateAvailabilityError || "";
        aggregateAvailability.hidden = !this.aggregateAvailabilityError;
      }
      const nestedAvailability = this.root.querySelector("[data-sac-nested-availability]");
      if (nestedAvailability) nestedAvailability.textContent = this.nestedDetailContext
        ? "Complete nested Detail available; opt in explicitly."
        : `Complete nested Detail unavailable on this publication.${this.nestedAvailabilityError ? ` ${this.nestedAvailabilityError}` : ""}`;
      setNestedRefusal(nestedAvailability, this.nestedDetailContext ? null : this.nestedAvailabilityRefusal || nestedError("Complete nested Detail unavailable on this publication.", "nested-unavailable"));
      this.populateLibraryControls();
      this.seedMutationState();
      this.renderAll();
      this.renderWritePanel();
      this.renderActionPanel();
      this.switchMainTab(initialSurfaceTab(this.access));
    }

    bind() {
      this.root.addEventListener("click", (event) => this.onClick(event));
      this.root.addEventListener("change", (event) => this.onChange(event));
      this.root.addEventListener("input", (event) => this.onInput(event));
      this.root.addEventListener("keydown", (event) => this.onKeyDown(event));
    }

    populateLibraryControls() {
      const library = this.contractQueryLibrary();
      const definitions = (kind) => Object.entries(library[kind] || {}).map(([id, spec]) => ({
        value: id,
        label: (spec && spec.label) || humanize(id),
      }));
      appendOptions(this.root.querySelector("[data-sac-projection]"), definitions("projections"), "", "Choose a projection");
      appendOptions(this.root.querySelector("[data-sac-view]"), definitions("views"), "", "Choose a view");
      appendOptions(this.root.querySelector("[data-sac-ordering]"), definitions("orderings"), "", "Custom ordering");
    }

    segmentOptions() {
      const library = this.contractQueryLibrary();
      const segments = library.segments || {};
      const inherited = this.state.mode === "view"
        ? (((library.views || {})[this.state.view] || {}).segments || []) : [];
      const grouped = new Set(this.segmentGroups().flatMap((group) => group.choices.map((choice) => choice.segment)));
      return Object.entries(segments)
        .filter(([id, spec]) => !grouped.has(id) && (!(spec && spec.picker_hidden)
          || this.state.segments.includes(id) || inherited.includes(id)))
        .map(([id, spec]) => ({value: id, label: (spec && spec.label) || humanize(id),
          description: spec && spec.description || ""}));
    }

    segmentGroups() {
      const groups = this.contractQueryLibrary().segment_picker_groups || {};
      return Object.entries(groups).map(([id, spec]) => ({
        id,
        label: spec.label,
        description: spec.description || "",
        offLabel: spec.off_label || "Off",
        choices: spec.choices || [],
        default: spec.default,
        defaultViews: spec.default_views,
      }));
    }

    setSegmentGroupChoice(groupId, choice) {
      const group = this.segmentGroups().find((entry) => entry.id === groupId);
      // null is unset (use the server default); an empty string is explicit Off.
      if (!group || (choice !== null && choice !== "" && !group.choices.some((entry) => entry.segment === choice))) return false;
      this.state.segmentChoices = {...this.state.segmentChoices, [groupId]: choice};
      if (choice === null) delete this.state.segmentChoices[groupId];
      const choices = new Set(group.choices.map((entry) => entry.segment));
      this.state.segments = this.state.segments.filter((id) => !choices.has(id));
      if (choice) this.state.segments.push(choice);
      return true;
    }

    effectiveSegmentIds(state = this.state) {
      const library = this.contractQueryLibrary();
      let ids = state.segments.slice();
      if (state.mode === "view") ids.push(...(((library.views || {})[state.view] || {}).segments || []));
      for (const group of this.segmentGroups()) {
        const belongs = (id) => group.choices.some((choice) => choice.segment === id);
        if (Object.hasOwn(state.segmentChoices || {}, group.id)) {
          ids = ids.filter((id) => !belongs(id));
          if (state.segmentChoices[group.id]) ids.push(state.segmentChoices[group.id]);
        } else if (!ids.some(belongs) && group.default && belongs(group.default)
            && (!group.defaultViews || group.defaultViews.includes("detail"))) {
          ids.push(group.default);
        }
      }
      return ids;
    }

    setUngroupedSegments(ids) {
      const grouped = new Set(this.segmentGroups().flatMap((group) => group.choices.map((choice) => choice.segment)));
      this.state.segments = [
        ...this.state.segments.filter((id) => grouped.has(id)),
        ...ids,
      ];
    }

    conflictingSegmentGroup(ids) {
      return this.segmentGroups().find((group) =>
        group.choices.filter((choice) => ids.includes(choice.segment)).length > 1
      );
    }

    renderSegments(options) {
      const container = this.root.querySelector("[data-sac-segments]");
      container.replaceChildren();
      const library = this.contractQueryLibrary();
      const inherited = this.state.mode === "view"
        ? (((library.views || {})[this.state.view] || {}).segments || []) : [];
      options.forEach((option) => {
        const label = element("label", "sac-segment-option");
        const checkbox = element("input");
        checkbox.type = "checkbox";
        checkbox.value = option.value;
        checkbox.dataset.sacSegmentChoice = "";
        checkbox.checked = this.state.segments.includes(option.value) || inherited.includes(option.value);
        checkbox.disabled = inherited.includes(option.value);
        const copy = element("span");
        copy.append(element("strong", "", option.label));
        if (option.description) copy.append(element("small", "sac-help", option.description));
        label.append(checkbox, copy);
        container.append(label);
      });
    }

    renderSegmentGroups() {
      const container = this.root.querySelector("[data-sac-segment-groups]");
      container.replaceChildren();
      const library = this.contractQueryLibrary();
      const viewSegments = this.state.mode === "view"
        ? (((library.views || {})[this.state.view] || {}).segments || []) : [];
      for (const group of this.segmentGroups()) {
        const fieldset = element("fieldset", "sac-segment-group");
        fieldset.append(element("legend", "", group.label));
        if (group.description) fieldset.append(element("small", "sac-help", group.description));
        const override = Object.hasOwn(this.state.segmentChoices || {}, group.id);
        const selected = group.choices.filter((choice) =>
          this.state.segments.includes(choice.segment) || viewSegments.includes(choice.segment));
        const defaultChoice = group.choices.find((choice) => choice.segment === group.default);
        const defaultLabel = defaultChoice ? `Default (${defaultChoice.label})` : "Default (unset)";
        const choices = [{unset: true, segment: "", label: defaultLabel}, {segment: "", label: group.offLabel}, ...group.choices];
        if (!override && selected.length > 1) choices.push({segment: "__conflict__", label: "Multiple selected; choose one"});
        for (const choice of choices) {
          const label = element("label", "sac-segment-group-choice");
          const radio = element("input");
          radio.type = "radio";
          radio.name = `sac-segment-group-${group.id}`;
          radio.value = choice.unset ? "__default__" : choice.segment;
          radio.dataset.sacSegmentGroup = group.id;
          if (choice.unset) radio.dataset.sacSegmentUnset = "true";
          radio.checked = override ? !choice.unset && choice.segment === this.state.segmentChoices[group.id]
            : selected.length > 1 ? choice.segment === "__conflict__"
            : selected.length ? !choice.unset && choice.segment === selected[0].segment : !!choice.unset;
          label.append(radio, document.createTextNode(choice.label));
          fieldset.append(label);
        }
        if (!override && viewSegments.some((id) => group.choices.some((choice) => choice.segment === id))) {
          fieldset.append(element("small", "sac-help", "Set by the named view; choose a segment or Off to override it."));
        }
        container.append(fieldset);
      }
    }

    writeContract() {
      return this.sourceKind === "description" ? this.descriptionWrites : ((this.domain && this.domain.writes) || {});
    }

    async lookupField(forSpec, search = "", options = {}) {
      if (!this.lookupPath || (!this.access.write && !this.access.action)) {
        throw new Error("Lookups require write or action permission on this domain.");
      }
      if (!this.canonicalClient) {
        throw new Error("Canonical client is not initialized.");
      }
      return this.canonicalClient.lookup(this.manifest, {
        for: forSpec,
        ...(search ? {search} : {}),
        ...(options.keys ? {keys: options.keys} : {}),
        ...(options.with ? {with: options.with} : {}),
        ...(options.limit !== undefined ? {limit: options.limit} : {}),
      }, options);
    }

    async previewSelectedAction(options = {}) {
      const model = this.buildActionRequest();
      if (model.errors.length) throw new Error(model.errors.join(" "));
      const action = this.selectedAction();
      if (!action || !this.previewActionPath || !this.canonicalClient) {
        throw new Error("Action preview is not available on this host.");
      }
      return this.canonicalClient.previewAction(this.manifest, action.id, model.payload, options);
    }

    rootFields() {
      if (this.sourceKind === "description") {
        return (Array.isArray(this.description?.fields) ? this.description.fields : [])
          .filter((field) => field && typeof field.path === "string" && !field.path.includes("."))
          .map((field) => ({
            name: field.path,
            label: (field.label && field.label !== field.path) ? field.label : humanize(field.path),
            type: String(field.type || "string").toLowerCase(),
            ...(field.lookup ? {lookup: field.lookup} : {}),
            column: {
              type: field.type,
              ...(Array.isArray(field.choices) ? {options: field.choices} : {}),
              ...(field.lookup ? {lookup: field.lookup} : {}),
            },
          }));
      }
      const source = this.domain && this.domain.source || {};
      const columns = source.columns || {};
      const names = Array.isArray(source.fields) ? source.fields : Object.keys(columns);
      return names.filter((name) => !(columns[name] || {}).internal).map((name) => ({
        name,
        label: (columns[name] || {}).label || humanize(name),
        type: String((columns[name] || {}).type || "string").toLowerCase(),
        column: columns[name] || {},
      }));
    }

    relationshipFields(spec) {
      const source = spec && spec.domain && spec.domain.source || {};
      const columns = source.columns || {};
      const names = Array.isArray(source.fields) ? source.fields : Object.keys(columns);
      return names.filter((name) => !(columns[name] || {}).internal).map((name) => ({
        name,
        label: (columns[name] || {}).label || humanize(name),
        type: String((columns[name] || {}).type || "string").toLowerCase(),
        column: columns[name] || {},
      }));
    }

    writeRelationships() {
      const relationships = this.domain && this.domain.writes && this.domain.writes.relationships || {};
      return Object.entries(relationships).filter(([_name, spec]) => {
        return spec && spec.writable && spec.cardinality !== "many"
          && spec.domain && spec.domain.writes;
      });
    }

    relationshipWriteOperations(spec, rootOperation = this.writeState.operation) {
      if (!["insert", "update"].includes(rootOperation)) return [];
      const allowed = new Set(Array.isArray(spec.allowed_ops) ? spec.allowed_ops : []);
      return ["insert", "update", "delete"].filter(operation => {
        const rule = spec.domain.writes.operations?.[operation];
        return allowed.has(operation) && rule?.enabled
          && (operation === "insert" || rootOperation === "update");
      });
    }

    writeOperations() {
      const operations = this.writeContract().operations || {};
      return ["insert", "update", "upsert", "delete"].filter((name) => {
        const spec = operations[name];
        return spec && spec.enabled;
      });
    }

    writeHeaderSpecs() {
      return operationHeaderSpecs(this.openapi, this.writePath);
    }

    writeExtensions(operation = this.writeState.operation) {
      if (!["insert", "update", "upsert"].includes(operation)) return [];
      return writeExtensionSpecs(this.openapi, this.writePath)
        .filter((spec) => !spec.operations || spec.operations.includes(operation));
    }

    // Required root fields that host properties can be given instead of
    // (orig_id, origin_key or origin): field name to those properties.
    writeAlternatives(operation = this.writeState.operation) {
      const fieldContract = this.writeContract().fields || {};
      const alternatives = new Map();
      this.writeExtensions(operation).forEach((spec) => spec.replaces.forEach((name) => {
        if (!writeFieldRequired(fieldContract[name], operation)) return;
        if (!alternatives.has(name)) alternatives.set(name, []);
        alternatives.get(name).push(spec);
      }));
      return alternatives;
    }

    // The form chosen for a field with alternatives: the field itself unless
    // one of its properties is included.
    writeAlternativeChoice(name, specs) {
      const extensions = this.writeState.extensions || {};
      const chosen = specs.find((spec) => extensions[spec.name] && extensions[spec.name].included);
      return chosen ? chosen.name : name;
    }

    chooseWriteAlternative(name, choice) {
      const specs = this.writeAlternatives().get(name) || [];
      const extensions = this.writeState.extensions || (this.writeState.extensions = {});
      this.writeState.included[name] = choice === name;
      specs.forEach((spec) => {
        const state = extensions[spec.name] || (extensions[spec.name] = {included: false, text: ""});
        state.included = spec.name === choice;
        if (state.included && !state.text) state.text = this.writeExtensionExample(spec);
      });
    }

    chooseWriteExtensionExample(name, index) {
      const spec = this.writeExtensions().find((candidate) => candidate.name === name);
      const choice = spec && spec.choices[Number(index)];
      if (!choice || index === "") return;
      const extensions = this.writeState.extensions || (this.writeState.extensions = {});
      extensions[name] = {included: true, text: JSON.stringify(choice.value, null, 2)};
    }

    writeExtensionExample(spec, operation = this.writeState.operation) {
      if (spec.boolean) return "true";
      return JSON.stringify(schemaExample(this.openapi, spec.schema, operation), null, 2);
    }

    writeFieldsForOperation(fields, fieldContract, operation) {
      const permission = ["insert", "upsert"].includes(operation) ? "insertable" : "updatable";
      return fields.filter((field) => {
        const spec = fieldContract[field.name];
        return operation !== "delete" && spec && spec[permission];
      }).map((field, index) => ({field, index})).sort((left, right) => {
        const leftRequired = writeFieldRequired(fieldContract[left.field.name], operation) ? 1 : 0;
        const rightRequired = writeFieldRequired(fieldContract[right.field.name], operation) ? 1 : 0;
        return rightRequired - leftRequired || left.index - right.index;
      }).map((entry) => entry.field);
    }

    actionCatalog() {
      if (this.sourceKind === "description") return this.descriptionActions;
      const operation = this.openapi && this.openapi.paths && this.openapi.paths[this.actionPath]
        && this.openapi.paths[this.actionPath].post;
      const advertised = operation && operation["x-selecto-actions"];
      if (Array.isArray(advertised)) return advertised.filter((action) => action && action.id);
      return Object.entries(this.domain && this.domain.actions || {}).map(([id, spec]) => Object.assign({id}, spec));
    }

    seedMutationState() {
      const operations = this.writeOperations();
      this.writeState.operation = operations[0] || "";
      const actions = this.actionCatalog();
      this.actionState.id = actions[0] ? actions[0].id : "";
      const primaryKey = this.domain && this.domain.source && this.domain.source.primary_key || "id";
      if (operations.includes("update") || operations.includes("delete")) {
        this.writeState.filters = [{field: primaryKey, op: "eq", value: ""}];
      }
      this.ensureActionGroups();
    }

    selectedAction() {
      return this.actionCatalog().find((action) => action.id === this.actionState.id) || null;
    }

    actionUsesGroups(action) {
      return Boolean(action && action.selection && action.selection.mode === "groups");
    }

    ensureActionGroups() {
      const action = this.selectedAction();
      if (this.actionUsesGroups(action) && !this.actionState.groups.length) {
        this.actionState.groups = [{ids: "", inputs: {}}];
      }
      if (!this.actionUsesGroups(action)) this.actionState.groups = [];
    }

    valueControl(type, value, attributes) {
      let control;
      if (type === "textarea") control = element("textarea", "");
      else if (type === "select") control = element("select", "");
      else {
        control = element("input", "");
        control.type = type === "number" ? "number"
          : type === "date" ? "date"
          : type === "datetime-local" ? "datetime-local" : "text";
      }
      Object.entries(attributes || {}).forEach(([name, setting]) => {
        if (name === "dataset") Object.assign(control.dataset, setting);
        else if (setting !== undefined) control[name] = setting;
      });
      if (type !== "select") control.value = value === undefined ? "" : value;
      return control;
    }

    writeValueControl(field, value, attributes) {
      const type = String(field.type || "string").toLowerCase();
      const choices = Array.isArray(field.column && field.column.options)
        ? field.column.options
        : Array.isArray(field.column && field.column.enum) ? field.column.enum : null;
      const kind = writeControlKind(field);
      const control = this.valueControl(kind, value, attributes);
      if (choices) {
        appendOptions(control, choices.map((choice) => {
          return choice && typeof choice === "object"
            ? {value: String(choice.value), label: choice.label || String(choice.value)}
            : {value: String(choice), label: String(choice)};
        }), value === undefined ? "" : String(value), "Choose…");
      } else if (type === "boolean") {
        appendOptions(control, [
          {value: "true", label: "True"}, {value: "false", label: "False"},
        ], value === undefined || value === "" ? "true" : String(value));
      }
      if (control.tagName === "INPUT" && control.type === "number") {
        control.step = type === "integer" || type === "epoch_datetime" ? "1" : "any";
      }
      if (control.tagName === "TEXTAREA") control.rows = 3;
      return control;
    }

    buildLookupHelper({kind, fieldId, lookupSpec, forSpec}) {
      const box = element("div", "sac-lookup-helper");
      box.dataset.sacLookupBox = `${kind}:${fieldId}`;
      const row = element("div", "sac-mutation-inline-row");
      const queryInput = element("input", "");
      queryInput.type = "search";
      queryInput.placeholder = lookupSpec.domain
        ? `Search ${humanize(lookupSpec.domain)}…`
        : `Search ${humanize(fieldId)}…`;
      queryInput.setAttribute("aria-label", `Lookup ${fieldId}`);
      queryInput.dataset.sacLookupQuery = `${kind}:${fieldId}`;
      const run = element("button", "sac-text-button", "Lookup");
      run.type = "button";
      run.dataset.sacLookupRun = `${kind}:${fieldId}`;
      run.dataset.sacLookupKind = kind;
      run.dataset.sacLookupField = fieldId;
      run.dataset.sacLookupFor = JSON.stringify(forSpec);
      row.append(queryInput, run);
      const results = element("div", "sac-lookup-results");
      results.dataset.sacLookupResults = `${kind}:${fieldId}`;
      box.append(row, results);
      return box;
    }

    async runLookupHelper(button) {
      const kind = button.dataset.sacLookupKind;
      const fieldId = button.dataset.sacLookupField;
      const key = `${kind}:${fieldId}`;
      const box = this.root.querySelector(`[data-sac-lookup-box="${key}"]`);
      const queryInput = box && box.querySelector("[data-sac-lookup-query]");
      const results = box && box.querySelector("[data-sac-lookup-results]");
      if (!results) return;
      let forSpec;
      try {
        forSpec = JSON.parse(button.dataset.sacLookupFor || "{}");
      } catch (_error) {
        return;
      }
      button.disabled = true;
      results.replaceChildren(element("small", "sac-help", "Searching…"));
      try {
        const envelope = await this.lookupField(forSpec, queryInput ? queryInput.value : "");
        const rows = Array.isArray(envelope?.data?.rows) ? envelope.data.rows : [];
        results.replaceChildren();
        if (!rows.length) {
          results.append(element("small", "sac-help", "No matching rows."));
          return;
        }
        rows.forEach((row) => {
          const chip = element("button", "sac-lookup-chip", `${row.label ?? row.key} (${row.key})`);
          chip.type = "button";
          chip.dataset.sacLookupPick = key;
          chip.dataset.sacLookupKind = kind;
          chip.dataset.sacLookupField = fieldId;
          chip.dataset.sacLookupKey = String(row.key);
          results.append(chip);
        });
        if (envelope?.data?.has_more) {
          results.append(element("small", "sac-help", "More matches exist — narrow search."));
        }
      } catch (error) {
        results.replaceChildren(element("small", "sac-required-field", error.message || "Lookup failed."));
      } finally {
        button.disabled = false;
      }
    }

    renderWritePanel() {
      const container = this.root.querySelector("[data-sac-write-builder]");
      container.replaceChildren();
      const operations = this.writeOperations();
      const heading = element("div", "sac-card-heading");
      const headingCopy = element("div", "");
      headingCopy.append(element("span", "sac-step", "1"), element("h2", "", "Build a governed write"));
      heading.append(headingCopy);
      container.append(heading);
      if (!operations.length) {
        container.append(element("p", "sac-empty-contract", "This domain does not publish any governed write operations."));
        this.syncWriteRequest();
        return;
      }

      const operationLabel = element("label", "sac-label", "Operation");
      const operation = element("select", "");
      operation.dataset.sacWriteOperation = "";
      appendOptions(operation, operations.map((name) => ({value: name, label: humanize(name)})), this.writeState.operation);
      container.append(operationLabel, operation);

      const headerSpecs = this.writeHeaderSpecs();
      if (headerSpecs.length) {
        container.append(element("span", "sac-label", "Request headers"));
        const headers = element("div", "sac-mutation-fields");
        headerSpecs.forEach((spec) => {
          const row = element("label", "sac-mutation-field");
          const copy = element("span", "");
          copy.append(
            element("strong", "", `${spec.name}${spec.required ? " *" : ""}`),
            element("code", "", "header"),
          );
          if (spec.description) copy.append(element("small", "sac-help", spec.description));
          const input = this.valueControl("text", this.writeState.headers[spec.name], {
            dataset: {sacWriteHeader: spec.name}, required: spec.required,
          });
          row.append(copy, input);
          headers.append(row);
        });
        container.append(headers);
      }

      const contract = this.writeContract();
      const fieldContract = contract.fields || {};
      const writable = this.writeFieldsForOperation(
        this.rootFields(), fieldContract, this.writeState.operation,
      );
      if (this.writeState.operation !== "delete") {
        container.append(element("span", "sac-label", "Assignments"));
        const list = element("div", "sac-mutation-fields");
        const alternatives = this.writeAlternatives();
        writable.forEach((field) => {
          if (alternatives.has(field.name)) {
            list.append(this.writeAlternativesControl(field, alternatives.get(field.name)));
            return;
          }
          const rule = fieldContract[field.name];
          const required = writeFieldRequired(rule, this.writeState.operation);
          if (required) this.writeState.included[field.name] = true;
          const row = element("label", "sac-mutation-field");
          const checkbox = element("input", "");
          checkbox.type = "checkbox";
          checkbox.checked = Boolean(this.writeState.included[field.name]);
          checkbox.disabled = required;
          checkbox.title = required ? "Required for insert" : "Include this assignment";
          checkbox.dataset.sacWriteInclude = field.name;
          const copy = element("span", "");
          copy.append(
            element("strong", "", `${field.label}${required ? " *" : ""}`),
            element("code", "", field.name),
          );
          if (required) copy.append(element("small", "sac-required-field", "Required for insert"));
          const input = this.writeValueControl(field, this.writeState.assignments[field.name], {
            dataset: {sacWriteField: field.name}, disabled: !checkbox.checked, required,
          });
          row.append(checkbox, copy, input);
          list.append(row);
          const lookupSpec = field.lookup || field.column?.lookup;
          if (this.lookupPath && lookupSpec) {
            list.append(this.buildLookupHelper({
              kind: "write",
              fieldId: field.name,
              lookupSpec,
              forSpec: {column: field.name},
            }));
          }
        });
        if (!writable.length) list.append(element("p", "sac-muted", "No fields are writable for this operation."));
        container.append(list);
      }

      this.renderWriteRelationships(container);
      this.renderWriteExtensions(container);

      if (["update", "delete"].includes(this.writeState.operation)) {
        const filterHeading = element("div", "sac-card-heading sac-mutation-subheading");
        const filterCopy = element("div", "");
        filterCopy.append(element("h2", "", "Target filters"));
        const add = element("button", "sac-text-button", "+ Filter");
        add.type = "button";
        add.dataset.sacAddWriteFilter = "";
        filterHeading.append(filterCopy, add);
        container.append(filterHeading);
        const fields = this.rootFields();
        const filters = element("div", "sac-mutation-filters");
        this.writeState.filters.forEach((filter, index) => {
          const row = element("div", "sac-write-filter");
          row.dataset.writeFilterIndex = String(index);
          const field = element("select", "");
          field.dataset.sacWriteFilterField = "";
          appendOptions(field, fields.map((item) => ({value: item.name, label: item.label})), filter.field);
          const op = element("select", "");
          op.dataset.sacWriteFilterOp = "";
          appendOptions(op, ["eq", "ne", "gt", "gte", "lt", "lte", "in", "is_null", "not_null"].map((name) => ({value: name, label: optionLabel(name)})), filter.op);
          const selectedField = fields.find((item) => item.name === filter.field) || {type: "string"};
          const value = filter.op === "in"
            ? this.valueControl("text", filter.value, {dataset: {sacWriteFilterValue: ""}})
            : this.writeValueControl(selectedField, filter.value, {
                dataset: {sacWriteFilterValue: ""},
              });
          value.hidden = /^(is_null|not_null)$/.test(filter.op);
          if (filter.op === "in") value.placeholder = "comma-separated values";
          const remove = element("button", "sac-icon-button", "×");
          remove.type = "button";
          remove.dataset.sacRemoveWriteFilter = String(index);
          row.append(field, op, value, remove);
          filters.append(row);
        });
        container.append(filters);
      }

      const countLabel = element("label", "sac-label", "Expected affected rows");
      const count = element("input", "");
      count.type = "number";
      count.min = "1";
      count.value = this.writeState.expectedCount;
      count.dataset.sacWriteExpected = "";
      container.append(countLabel, count);

      const returningLabel = element("label", "sac-label", "Return fields");
      const returning = element("select", "");
      returning.multiple = true;
      returning.size = Math.min(6, Math.max(2, this.rootFields().length));
      returning.dataset.sacWriteReturning = "";
      appendOptions(returning, this.rootFields().map((field) => ({value: field.name, label: field.label})), "");
      Array.from(returning.options).forEach((option) => (option.selected = this.writeState.returning.includes(option.value)));
      container.append(returningLabel, returning);

      if (this.writeState.operation === "upsert") {
        [["Conflict target", "sacWriteConflict", this.writeState.conflictTarget], ["Update on conflict", "sacWriteUpdateFields", this.writeState.updateFields]].forEach(([labelText, datasetName, selected]) => {
          container.append(element("label", "sac-label", labelText));
          const select = element("select", "");
          select.multiple = true;
          select.size = Math.min(6, Math.max(2, this.rootFields().length));
          select.dataset[datasetName] = "";
          appendOptions(select, this.rootFields().map((field) => ({value: field.name, label: field.label})), "");
          Array.from(select.options).forEach((option) => (option.selected = selected.includes(option.value)));
          container.append(select);
        });
      }

      if (this.sourceKind === "description" && (this.description?.retry_key || this.writeState.retryKey)) {
        const hours = this.description?.retry_key?.hours;
        container.append(element("label", "sac-label", hours ? `Retry key (idempotency · ${hours}h)` : "Retry key (idempotency)"));
        const retryRow = element("div", "sac-mutation-inline-row");
        const retryInput = this.valueControl("text", this.writeState.retryKey, {
          dataset: {sacWriteRetryKey: ""},
          placeholder: "Optional UUID for safe replay",
        });
        const retryBtn = element("button", "sac-text-button", "Generate UUID");
        retryBtn.type = "button";
        retryBtn.dataset.sacGenerateWriteRetryKey = "";
        retryRow.append(retryInput, retryBtn);
        container.append(retryRow);
      }

      if (this.sourceKind === "description" && ["update", "delete"].includes(this.writeState.operation)) {
        container.append(element("label", "sac-label", "Row revision (optimistic concurrency)"));
        const revRow = element("div", "sac-mutation-inline-row");
        const revInput = this.valueControl("text", this.writeState.rowRevision, {
          dataset: {sacWriteRowRevision: ""},
          placeholder: "Optional row_revision from query",
        });
        const revMode = element("select", "");
        revMode.setAttribute("aria-label", "Row revision transport");
        revMode.dataset.sacWriteRowRevisionMode = "";
        appendOptions(revMode, [
          {value: "body", label: "In body (row_revision)"},
          {value: "if-match", label: "In header (If-Match)"},
        ], this.writeState.rowRevisionMode || "body");
        revRow.append(revInput, revMode);
        container.append(revRow);
      }
      this.syncWriteRequest();
    }

    renderWriteRelationships(container) {
      const relationships = this.writeRelationships();
      if (!relationships.length || !["insert", "update"].includes(this.writeState.operation)) return;
      container.append(element("span", "sac-label", "Related records"));
      relationships.forEach(([name, spec]) => {
        const nestedWrites = spec.domain.writes || {};
        const operations = this.relationshipWriteOperations(spec);
        if (!operations.length) return;
        const state = this.writeState.relationships[name] || (this.writeState.relationships[name] = {
          enabled: false, operation: operations[0], assignments: {}, included: {}, returning: [],
        });
        if (!operations.includes(state.operation)) state.operation = operations[0];
        const fieldset = element("fieldset", "sac-write-relationship");
        const legend = element("legend", "");
        const enabled = element("input", "");
        enabled.type = "checkbox";
        enabled.checked = Boolean(state.enabled);
        enabled.dataset.sacWriteRelationship = name;
        legend.append(enabled, document.createTextNode(` ${humanize(name)}`));
        fieldset.append(legend);

        const operationLabel = element("label", "sac-label", "Related operation");
        const operation = element("select", "");
        operation.disabled = !state.enabled;
        operation.dataset.sacWriteRelationshipOperation = name;
        appendOptions(operation, operations.map((value) => ({value, label: humanize(value)})), state.operation);
        fieldset.append(operationLabel, operation);
        if (state.operation === "delete") {container.append(fieldset); return;}

        const fields = this.writeFieldsForOperation(
          this.relationshipFields(spec), nestedWrites.fields || {}, state.operation,
        );
        const list = element("div", "sac-mutation-fields");
        fields.forEach((field) => {
          const rule = nestedWrites.fields && nestedWrites.fields[field.name];
          const required = writeFieldRequired(rule, state.operation);
          if (required) state.included[field.name] = true;
          const row = element("label", "sac-mutation-field");
          const include = element("input", "");
          include.type = "checkbox";
          include.checked = Boolean(state.included[field.name]);
          include.disabled = !state.enabled || required;
          include.title = required ? "Required for insert" : "Include this assignment";
          include.dataset.sacWriteRelationshipInclude = name;
          include.dataset.field = field.name;
          const copy = element("span", "");
          copy.append(
            element("strong", "", `${field.label}${required ? " *" : ""}`),
            element("code", "", field.name),
          );
          if (required) copy.append(element("small", "sac-required-field", "Required for insert"));
          const input = this.writeValueControl(field, state.assignments[field.name], {
            dataset: {sacWriteRelationshipField: name, field: field.name},
            disabled: !state.enabled || !include.checked, required,
          });
          row.append(include, copy, input);
          list.append(row);
        });
        fieldset.append(list);
        const returningLabel = element("label", "sac-label", "Return related fields");
        const returning = element("select", "");
        returning.multiple = true;
        returning.size = Math.min(6, Math.max(2, this.relationshipFields(spec).length));
        returning.disabled = !state.enabled;
        returning.dataset.sacWriteRelationshipReturning = name;
        appendOptions(returning, this.relationshipFields(spec).map((field) => ({value: field.name, label: field.label})), "");
        Array.from(returning.options).forEach((option) => (option.selected = (state.returning || []).includes(option.value)));
        fieldset.append(returningLabel, returning);
        container.append(fieldset);
      });
    }

    // One required field and the properties it can be given as, with a
    // picker for which form the request uses.
    writeAlternativesControl(field, specs) {
      const choice = this.writeAlternativeChoice(field.name, specs);
      if (choice === field.name) this.writeState.included[field.name] = true;
      const title = field.label.replace(/\s+id$/i, "") || field.label;
      const fieldset = element("fieldset", "sac-write-relationship sac-write-alternatives");
      fieldset.append(element("legend", "", `${title} *`));
      fieldset.append(element("small", "sac-required-field",
        `One of these is required for ${this.writeState.operation}`));
      const picker = element("div", "sac-write-alternative-picker");
      picker.setAttribute("role", "radiogroup");
      picker.setAttribute("aria-label", `${title}: give one of`);
      [field.name].concat(specs.map((spec) => spec.name)).forEach((name) => {
        const option = element("label", "");
        const radio = element("input", "");
        radio.type = "radio";
        radio.name = `sac-write-alternative-${field.name}`;
        radio.value = name;
        radio.checked = name === choice;
        radio.dataset.sacWriteAlternative = field.name;
        option.append(radio, element("code", "", name));
        picker.append(option);
      });
      fieldset.append(picker);
      if (choice === field.name) {
        const row = element("label", "sac-mutation-field");
        const copy = element("span", "");
        copy.append(element("strong", "", field.label), element("code", "", field.name));
        row.append(copy, this.writeValueControl(field, this.writeState.assignments[field.name], {
          dataset: {sacWriteField: field.name}, required: true,
        }));
        fieldset.append(row);
      } else {
        const spec = specs.find((candidate) => candidate.name === choice);
        fieldset.append(...this.writeExtensionControls(spec, this.writeState.extensions[spec.name]));
      }
      return fieldset;
    }

    renderWriteExtensions(container) {
      const grouped = new Set([].concat(...Array.from(this.writeAlternatives().values()))
        .map((spec) => spec.name));
      const specs = this.writeExtensions().filter((spec) => !grouped.has(spec.name));
      if (!specs.length) return;
      container.append(element("span", "sac-label", "Additional request properties"));
      const extensions = this.writeState.extensions || (this.writeState.extensions = {});
      specs.forEach((spec) => {
        const state = extensions[spec.name] || (extensions[spec.name] = {included: false, text: ""});
        const fieldset = element("fieldset", "sac-write-relationship sac-write-extension");
        const legend = element("legend", "");
        const include = element("input", "");
        include.type = "checkbox";
        include.checked = Boolean(state.included);
        include.dataset.sacWriteExtensionInclude = spec.name;
        legend.append(include, document.createTextNode(" "), element("code", "", spec.name));
        fieldset.append(legend, ...this.writeExtensionControls(spec, state));
        container.append(fieldset);
      });
    }

    // A write property's description, example picker and value control.
    writeExtensionControls(spec, state) {
      const controls = [];
      if (spec.description) controls.push(element("p", "sac-help", spec.description));
      let input;
      if (spec.boolean) {
        input = element("select", "");
        appendOptions(input, [{value: "true", label: "true"}, {value: "false", label: "false"}], state.text || "true");
      } else {
        input = element("textarea", "sac-request-editor");
        input.spellcheck = false;
        input.rows = Math.min(14, Math.max(4, String(state.text).split("\n").length + 1));
        input.value = state.text;
        input.placeholder = this.writeExtensionExample(spec);
      }
      input.setAttribute("aria-label", spec.name);
      input.disabled = !state.included;
      input.dataset.sacWriteExtension = spec.name;
      if (spec.choices.length && !spec.boolean) {
        const choice = element("select", "");
        choice.setAttribute("aria-label", `${spec.name} example`);
        choice.dataset.sacWriteExtensionChoice = spec.name;
        appendOptions(choice, spec.choices.map((item, index) => ({value: String(index), label: item.label})), "", "Fill with an example…");
        controls.push(choice);
      }
      controls.push(input);
      return controls;
    }

    actionInputControl(spec, value, dataset) {
      const type = String(spec.type || "string").toLowerCase();
      const control = this.valueControl(type, value, {dataset});
      if (type === "select") {
        const options = Array.isArray(spec.options) ? spec.options : [];
        appendOptions(control, options.map((option) => ({
          value: String(option.value), label: option.label || String(option.value),
        })), value || "", spec.required ? "Choose…" : "None");
      }
      if (spec.minimum !== undefined) control.min = spec.minimum;
      if (spec.maximum !== undefined) control.max = spec.maximum;
      if (spec.max_length !== undefined) control.maxLength = spec.max_length;
      if (spec.rows !== undefined && control.tagName === "TEXTAREA") control.rows = spec.rows;
      return control;
    }

    actionInputSpecs(specs) {
      if (Array.isArray(specs)) return specs;
      if (!isPlainObject(specs)) return [];
      return Object.entries(specs).map(([id, spec]) => Object.assign({id}, spec || {}));
    }

    appendActionInputs(container, specs, values, groupIndex) {
      this.actionInputSpecs(specs).forEach((spec) => {
        const label = element("label", "sac-action-input");
        label.append(element("span", "sac-label", `${spec.label || humanize(spec.id)}${spec.required ? " *" : ""}`));
        const dataset = groupIndex === undefined
          ? {sacActionInput: spec.id}
          : {sacActionGroupInput: spec.id, groupIndex: String(groupIndex)};
        const control = this.actionInputControl(spec, values[spec.id], dataset);
        label.append(control);
        container.append(label);
      });
    }

    renderActionPanel() {
      const container = this.root.querySelector("[data-sac-action-builder]");
      container.replaceChildren();
      const actions = this.actionCatalog();
      const heading = element("div", "sac-card-heading");
      const headingCopy = element("div", "");
      headingCopy.append(element("span", "sac-step", "1"), element("h2", "", "Choose an action"));
      heading.append(headingCopy);
      container.append(heading);
      if (!actions.length) {
        container.append(element("p", "sac-empty-contract", "No actions are available in this governed domain."));
        this.syncActionRequest();
        return;
      }
      const picker = element("select", "");
      picker.dataset.sacActionId = "";
      appendOptions(picker, actions.map((action) => ({value: action.id, label: action.label || action.name || humanize(action.id)})), this.actionState.id);
      container.append(element("label", "sac-label", "Action"), picker);
      const action = this.selectedAction();
      if (action && action.description) container.append(element("p", "sac-help", action.description));
      if (action && action.confirmation && action.confirmation.required) {
        const notice = element("div", "sac-confirmation-notice");
        notice.dataset.sacActionConfirmationNotice = "";
        notice.append(
          element("strong", "", "Human confirmation required"),
          element("div", "", action.confirmation.message || "An approver must review a preview before this action executes."),
          element("p", "", "Use Preview action first to inspect changes and obtain a confirmation token. Sending without a confirmed single-use warrant returns 428 action_confirmation_required."),
        );
        container.append(notice);
      }
      const inputs = element("div", "sac-action-inputs");
      this.appendActionInputs(inputs, action && action.inputs, this.actionState.inputs);
      if (action && action.remoteWriteV1 && this.lookupPath) {
        this.actionInputSpecs(action.inputs).forEach((spec) => {
          if (spec.lookup) {
            inputs.append(this.buildLookupHelper({
              kind: "action",
              fieldId: spec.id,
              lookupSpec: spec.lookup,
              forSpec: {action: action.id, input: spec.id},
            }));
          }
        });
      }
      container.append(inputs);

      if (this.actionUsesGroups(action)) {
        const groupsHeading = element("div", "sac-card-heading sac-mutation-subheading");
        const groupCopy = element("div", "");
        groupCopy.append(element("h2", "", "Target groups"));
        const add = element("button", "sac-text-button", "+ Group");
        add.type = "button";
        add.dataset.sacAddActionGroup = "";
        add.disabled = this.actionState.groups.length >= Number(action.selection.max_groups || 6);
        groupsHeading.append(groupCopy, add);
        container.append(groupsHeading);
        const groups = element("div", "sac-action-groups");
        this.actionState.groups.forEach((group, index) => {
          const card = element("section", "sac-action-group");
          const groupHeading = element("div", "sac-card-heading");
          const marker = action.selection.markers && action.selection.markers[index];
          const groupTitle = element("div", "");
          groupTitle.append(element("strong", "", marker && marker.label || `Group ${index + 1}`));
          const remove = element("button", "sac-icon-button", "×");
          remove.type = "button";
          remove.dataset.sacRemoveActionGroup = String(index);
          groupHeading.append(groupTitle, remove);
          const ids = element("textarea", "");
          ids.value = group.ids || "";
          ids.placeholder = "IDs, separated by commas or new lines";
          ids.dataset.sacActionGroupIds = String(index);
          card.append(groupHeading, element("span", "sac-label", "Target IDs *"), ids);
          this.appendActionInputs(card, action.selection.group_inputs || [], group.inputs, index);
          groups.append(card);
        });
        container.append(groups);
      } else if (!action || !action.remoteWriteV1 || (action.targetsSpec && Array.isArray(action.targetsSpec.key) && action.targetsSpec.key.length)) {
        const keyName = action?.targetsSpec?.key?.[0];
        const min = action?.targetsSpec?.min;
        const max = action?.targetsSpec?.max;
        const rangeHint = min !== undefined || max !== undefined
          ? ` (${min ?? 1}${max !== undefined && max !== min ? `–${max}` : ""})`
          : "";
        const ids = element("textarea", "");
        ids.value = this.actionState.targetIds;
        ids.placeholder = keyName ? `${keyName} values, separated by commas or new lines` : "IDs, separated by commas or new lines";
        ids.dataset.sacActionTargetIds = "";
        container.append(element("label", "sac-label", keyName ? `Target ${keyName}s${rangeHint} *` : "Target IDs *"), ids);
      }

      if (action && action.remoteWriteV1) {
        if (this.description?.retry_key || this.actionState.retryKey) {
          const hours = this.description?.retry_key?.hours;
          container.append(element("label", "sac-label", hours ? `Retry key (idempotency · ${hours}h)` : "Retry key (idempotency)"));
          const retryRow = element("div", "sac-mutation-inline-row");
          const retryInput = this.valueControl("text", this.actionState.retryKey, {
            dataset: {sacActionRetryKey: ""},
            placeholder: "Optional UUID for safe replay",
          });
          const retryBtn = element("button", "sac-text-button", "Generate UUID");
          retryBtn.type = "button";
          retryBtn.dataset.sacGenerateActionRetryKey = "";
          retryRow.append(retryInput, retryBtn);
          container.append(retryRow);
        }
        if (action.targetsSpec && Array.isArray(action.targetsSpec.key) && action.targetsSpec.key.length) {
          container.append(element("label", "sac-label", "Row revision (single target)"));
          const revRow = element("div", "sac-mutation-inline-row");
          const revInput = this.valueControl("text", this.actionState.rowRevision, {
            dataset: {sacActionRowRevision: ""},
            placeholder: "Optional row_revision from query",
          });
          const revMode = element("select", "");
          revMode.setAttribute("aria-label", "Action row revision transport");
          revMode.dataset.sacActionRowRevisionMode = "";
          appendOptions(revMode, [
            {value: "body", label: "On target (row_revision)"},
            {value: "if-match", label: "In header (If-Match)"},
          ], this.actionState.rowRevisionMode || "body");
          revRow.append(revInput, revMode);
          container.append(revRow);
        }
        if (this.rootFields().length) {
          container.append(element("label", "sac-label", "Return fields"));
          const returning = element("select", "");
          returning.multiple = true;
          returning.size = Math.min(6, Math.max(2, this.rootFields().length));
          returning.dataset.sacActionReturning = "";
          appendOptions(returning, this.rootFields().map((field) => ({value: field.name, label: field.label})), "");
          Array.from(returning.options).forEach((option) => (option.selected = (this.actionState.returning || []).includes(option.value)));
          container.append(returning);
        }
      }
      this.renderActionPreviewSummary();
      this.syncActionRequest();
    }

    renderAll() {
      if (this.queryProfile === "aggregate") { this.renderAggregateBuilder(); this.syncRequest(); return; }
      const resourceGet = this.state.queryMethod === "get" && Boolean(this.resourcePath);
      const mode = this.state.mode;
      this.root.querySelectorAll("[data-sac-query-method]").forEach((radio) => {
        radio.checked = radio.value === (resourceGet ? "get" : "post");
      });
      this.root.querySelector("[data-sac-resource-id-wrap]").hidden = !resourceGet;
      this.root.querySelector("[data-sac-resource-id]").value = this.state.resourceId;
      this.renderDateFormats();
      this.renderAsOf(this.root.querySelector("[data-sac-resource-as-of-slot]"), "flat");
      this.root.querySelector("[data-sac-post-source]").hidden = resourceGet;
      this.root.querySelectorAll("[data-sac-post-query-card]").forEach((card) => (card.hidden = resourceGet));
      this.root.querySelector("[data-sac-post-editor-actions]").hidden = resourceGet;
      this.root.querySelector("[data-sac-query-method-badge]").textContent = resourceGet ? "GET" : "POST";
      this.root.querySelector("[data-sac-run-label]").textContent = resourceGet ? "Run GET" : "Run query";
      this.root.querySelector("[data-sac-mode]").value = mode;
      this.root.querySelector("[data-sac-select-mode]").hidden = !resourceGet && mode !== "select";
      this.root.querySelector("[data-sac-projection-mode]").hidden = resourceGet || mode !== "projection";
      this.root.querySelector("[data-sac-view-mode]").hidden = resourceGet || mode !== "view";
      this.root.querySelector("[data-sac-projection]").value = this.state.projection;
      this.root.querySelector("[data-sac-view]").value = this.state.view;
      this.root.querySelector("[data-sac-ordering]").value = this.state.ordering;
      this.root.querySelector("[data-sac-row-format]").value = this.state.rowFormat;
      this.root.querySelector("[data-sac-response-format]").value = this.state.responseFormat;
      this.renderResponseFileOptions();
      const limitInput = this.root.querySelector("[data-sac-limit]");
      const pageMost = Number(this.description?.page?.most);
      if (Number.isInteger(pageMost) && pageMost > 0) limitInput.max = String(pageMost);
      limitInput.value = this.state.limit;
      this.root.querySelector("[data-sac-offset]").value = this.state.offset;
      this.root.querySelector("[data-sac-timezone]").value = this.state.timezone;
      this.renderTimezone();
      const segmentOptions = this.segmentOptions();
      this.root.querySelector("[data-sac-segment-list]").hidden = !segmentOptions.length;
      this.renderSegments(segmentOptions);
      this.renderSegmentGroups();
      this.renderSelectedFields();
      this.renderNormalization();
      if (resourceGet) this.root.querySelector("[data-sac-normalization]").hidden = true;
      this.renderFieldList();
      this.renderViewHelp();
      this.renderParameters();
      this.renderFilters();
      this.renderAsOf(this.root.querySelector("[data-sac-as-of-slot]"), "flat");
      this.renderFilterFieldList();
      this.renderOrders();
      this.renderQuerySections();
      this.syncRequest();
    }

    renderDateFormats() {
      const {values, defaultValue} = this.resourceDateFormats;
      this.root.querySelector("[data-sac-date-format-wrap]").hidden = !values.length;
      const select = this.root.querySelector("[data-sac-date-format]");
      select.replaceChildren();
      appendOptions(select, [
        {value: "", label: defaultValue ? `Default (${dateFormatLabel(defaultValue)})` : "Default"},
        ...values.filter((value) => value !== defaultValue).map((value) => ({value, label: dateFormatLabel(value)})),
      ], this.state.dateFormat);
    }

    renderNormalization() {
      const container = this.root.querySelector("[data-sac-normalization]");
      const selectItems = this.openapi && this.openapi.components && this.openapi.components.schemas
        && this.openapi.components.schemas.SelectoQuery
        && this.openapi.components.schemas.SelectoQuery.properties
        && this.openapi.components.schemas.SelectoQuery.properties.select
        && this.openapi.components.schemas.SelectoQuery.properties.select.items;
      const supportsSubtables = selectItems && Array.isArray(selectItems.oneOf)
        && selectItems.oneOf.some((item) => String(item && item.$ref || "").endsWith("/SelectoSubtableSelection"));
      const associations = this.domain && this.domain.source && this.domain.source.associations || {};
      const schemas = this.domain && this.domain.schemas || {};
      const selected = new Set(this.state.selectedFields.map((item) => item.field.split(".")[0]));
      const names = Object.keys(associations).filter((name) => {
        const specification = associations[name] || {};
        return associationIsMany(specification, schemas) && selected.has(name);
      }).sort();
      if (!supportsSubtables || !names.length) {
        container.replaceChildren();
        container.hidden = true;
        return;
      }
      container.hidden = false;
      container.replaceChildren(element("span", "sac-label", "To-many relationships"));
      names.forEach((name) => {
        const label = element("label", "sac-normalization-option");
        const checkbox = element("input", "");
        checkbox.type = "checkbox";
        checkbox.value = name;
        checkbox.dataset.sacSubtable = "";
        checkbox.checked = this.state.subtables.includes(name);
        const description = element("span", "");
        description.append("Return ", element("code", "", name), " as a subtable");
        label.append(checkbox, description);
        container.append(label);
      });
      container.append(element(
        "p", "sac-help",
        "A subtable preserves one root row. Unchecked to-many fields remain flat and may repeat the root row."
      ));
    }

    renderSelectedFields() {
      const container = this.root.querySelector("[data-sac-selected-fields]");
      container.replaceChildren();
      if (!this.state.selectedFields.length) {
        container.append(element(
          "p", "sac-muted",
          this.state.queryMethod === "get"
            ? "No additional fields selected; the baseline resource fields will still be returned."
            : "Choose at least one field.",
        ));
        return;
      }
      const tones = pickTones(this.state.selectedFields.map((selection) => selection.field));
      this.state.selectedFields.forEach((selection, index) => {
        const path = selection.field;
        const field = this.fieldMap.get(path) || {path, label: path, type: "field"};
        const {row, copy, actions} = this.selectedFieldChip(field, tones);
        row.dataset.field = path;
        row.dataset.selectionId = selection.id;
        const configured = [selection.alias && `as ${selection.alias}`, selection.format].filter(Boolean).join(" · ");
        if (configured) copy.append(element("small", "sac-field-config-summary", configured));
        const actionsAvailable = this.state.queryMethod === "get"
          ? [["up", "↑", "Move up"], ["down", "↓", "Move down"], ["remove", "×", "Remove"]]
          : [["configure", "Configure", "Configure"], ["up", "↑", "Move up"], ["down", "↓", "Move down"], ["remove", "×", "Remove"]];
        actionsAvailable.forEach(([action, text, label]) => {
          const button = element("button", "", text);
          button.type = "button";
          button.dataset.sacFieldAction = action;
          button.setAttribute("aria-label", `${label} ${field.label}`);
          if (action === "configure") {
            button.classList.add("sac-configure-field");
            button.setAttribute("aria-expanded", String(this.state.configuredField === selection.id));
          }
          if ((action === "up" && index === 0) || (action === "down" && index === this.state.selectedFields.length - 1)) button.disabled = true;
          actions.append(button);
        });
        if (this.state.configuredField === selection.id) {
          row.classList.add("is-configuring");
          row.append(this.fieldConfiguration(field, selection));
        }
        container.append(row);
      });
    }

    selectedFieldChip(field, tones) {
      const row = element("div", "sac-selected-field");
      markPicked(row, field.path || field.id, tones);
      const handle = element("span", "sac-drag", "⋮⋮");
      handle.setAttribute("aria-hidden", "true");
      const copy = element("div", "sac-selected-copy");
      copy.append(element("strong", "", field.label), element("code", "", fieldSignature(field)));
      const actions = element("div", "sac-field-actions");
      row.append(handle, copy, actions);
      return {row, copy, actions};
    }

    announceChooser(message) {
      const status = this.root.querySelector("[data-sac-chooser-status]");
      if (status) status.textContent = message;
    }

    selectionSchema() {
      return this.openapi && this.openapi.components && this.openapi.components.schemas
        && this.openapi.components.schemas.SelectoSelection || {};
    }

    fieldFormats(field) {
      if (!field || !TEMPORAL_TYPES.has(field.type)) return [];
      const format = (this.selectionSchema().properties || {}).format || {};
      return Array.isArray(format.enum) ? format.enum.filter((value) => typeof value === "string") : [];
    }

    fieldConfiguration(field, config) {
      const panel = element("div", "sac-field-configuration");
      const aliasLabel = element("label", "");
      aliasLabel.append(element("span", "", "Result alias"));
      const alias = element("input", "");
      alias.type = "text";
      alias.value = config.alias || "";
      alias.placeholder = field.path.replace(/\./g, "_");
      alias.pattern = "[A-Za-z_][A-Za-z0-9_]*";
      alias.maxLength = 80;
      alias.dataset.sacFieldAlias = "";
      alias.setAttribute("aria-label", `Result alias for ${field.label}`);
      aliasLabel.append(alias);
      panel.append(aliasLabel);

      const formats = this.fieldFormats(field);
      if (formats.length) {
        const formatLabel = element("label", "");
        formatLabel.append(element("span", "", "Format"));
        const format = element("select", "");
        format.dataset.sacFieldFormat = "";
        format.setAttribute("aria-label", `Format for ${field.label}`);
        appendOptions(format, formats.map((value) => ({value, label: humanize(value)})), config.format || "", "Default");
        formatLabel.append(format);
        panel.append(formatLabel);
      }
      return panel;
    }

    renderFieldList() {
      if (this.queryProfile === "aggregate") return this.renderAvailableFields("group", this.aggregateGroupFields());
      this.renderAvailableFields("field", this.fields.filter((field) =>
        !field.pickerHidden
          && field.selectable !== false
          && (this.state.queryMethod !== "get" || !this.fieldTraversesManyPath(field.path))
      ));
    }

    renderAvailableFields(kind, fields) {
      const aggregate = this.queryProfile === "aggregate";
      const search = kind;
      const query = (this.root.querySelector(`[data-sac-${search}-search]`).value || "").trim().toLowerCase();
      const container = this.root.querySelector(`[data-sac-${search === "filter" ? "filter-field" : search}-list]`);
      const selected = new Set(kind === "group" ? this.aggregateState.groupBy : kind === "measure" ? [] : kind === "field"
        ? this.state.selectedFields.map((selection) => selection.field)
        : (aggregate ? this.aggregateState.filters.filter((filter) => !filter.retained) : this.state.filters).map((filter) => filter.field));
      const tones = pickTones(selected);
      if (!this.availableSearch[kind]) container.querySelectorAll("[data-sac-available-group]").forEach((group) => {
        this.availableGroupOpen[kind].set(group.dataset.sacAvailableGroup, group.open);
      });
      container.replaceChildren();
      const ordered = fieldGroups(fields, this.contractName() || "Main record");
      let shown = 0;
      ordered.forEach(([key, group]) => {
        const headingMatches = query && `${group.label} ${key}`.toLowerCase().includes(query);
        const matches = group.fields.filter((field) => !query || headingMatches
          || `${field.path} ${field.label} ${field.leafLabel || ""} ${field.type} ${kind === "measure" ? (field.aggregates || []).map(fn => `${fn} ${AGGREGATE_LABELS[fn] || fn}`).join(" ") : ""}`.toLowerCase().includes(query));
        if (!matches.length) return;
        shown += matches.length;
        const details = element("details", "sac-available-group");
        details.dataset.sacAvailableGroup = key;
        details.open = query ? true : (this.availableGroupOpen[kind].get(key) ?? !key);
        details.append(element("summary", "", `${group.label} (${matches.length})`));
        matches.forEach((field) => {
          if (kind === "measure") {
            const row = element("div", "sac-available-field sac-measure-choice");
            const copy = element("span", ""); copy.append(element("strong", "", field.leafLabel || field.label));
            const functions = element("div", "sac-compact-actions");
            (field.aggregates || []).forEach(fn => {
              const add = element("button", "sac-text-button", field.id ? AGGREGATE_LABELS[fn] || fn : "Count rows");
              add.type = "button"; add.dataset.sacAddMeasure = field.id; add.dataset.fn = fn;
              add.setAttribute("aria-label", field.id ? `Add ${AGGREGATE_LABELS[fn] || fn} of ${field.label}` : "Add Count of rows");
              functions.append(add);
            });
            row.append(copy, functions); details.append(row); return;
          }
          const button = element("button", "sac-available-field");
          button.type = "button";
          if (kind === "group") { button.dataset.sacAddGroup = field.id; button.disabled = selected.has(field.id); }
          else if (kind === "field") button.dataset.sacAddField = field.path;
          else button.dataset.sacAddFilter = field.path;
          const fieldKey = kind === "group" ? field.id : field.path;
          if (selected.has(fieldKey)) {
            markPicked(button, fieldKey, tones);
            button.setAttribute("aria-label", kind === "group" ? `${field.label} already grouped` : `Add another ${field.label} ${kind === "field" ? "column" : "filter"}`);
          }
          const copy = element("span");
          copy.append(element("strong", "", field.groupKey ? field.leafLabel || field.label : field.label));
          copy.append(element("code", "", fieldSignature(field)));
          button.append(copy, element("b", "", "+"));
          details.append(button);
        });
        container.append(details);
      });
      if (!shown) container.append(element("p", "sac-muted", `No matching available ${kind === "measure" ? "measures" : kind === "filter" ? "filters" : "fields"}.`));
      this.availableSearch[kind] = query;
    }

    renderViewHelp() {
      const help = this.root.querySelector("[data-sac-view-help]");
      const view = (this.contractQueryLibrary().views || {})[this.state.view];
      if (!view) {
        help.textContent = "A view supplies its projection, segments, and default ordering.";
        return;
      }
      const parts = [];
      if (view.projection) parts.push(`Projection: ${view.projection}`);
      if ((view.segments || []).length) parts.push(`Segments: ${view.segments.join(", ")}`);
      if (view.ordering) parts.push(`Ordering: ${view.ordering}`);
      help.textContent = parts.join(" · ") || "This view has no additional metadata.";
    }

    activeParameterSpecs() {
      const library = this.contractQueryLibrary();
      return segmentParameterSpecs(library, this.effectiveSegmentIds());
    }

    renderParameters() {
      const container = this.root.querySelector("[data-sac-parameters]");
      container.replaceChildren();
      const specs = this.activeParameterSpecs();
      Object.entries(specs).forEach(([name, spec]) => {
        const label = element("label", "sac-parameter");
        const text = element("span", "", (spec.label || humanize(name)) + (spec.required ? " *" : ""));
        const input = element("input", "");
        input.dataset.sacParameter = name;
        input.value = this.state.parameters[name] !== undefined
          ? this.state.parameters[name]
          : (spec.default !== undefined ? spec.default : "");
        input.placeholder = spec.type || "value";
        label.append(text, input);
        container.append(label);
      });
    }

    advertisedFilterOperators() {
      const operation = this.openapi?.paths?.[this.queryPath]?.post;
      const body = schemaParts(this.openapi, operation?.requestBody).find(schema => schema.content)?.content;
      const requestSchemas = schemaParts(this.openapi, body?.["application/json"]?.schema);
      const querySchemas = requestSchemas.flatMap(schema => [schema, ...schemaParts(this.openapi, schema.properties?.query)]);
      const filters = querySchemas.flatMap(schema => schemaParts(this.openapi, schema.properties?.filters))
        .flatMap(schema => schemaParts(this.openapi, schema.items));
      return [...new Set([...schemaParts(this.openapi, this.openapi?.components?.schemas?.SelectoFilter), ...filters]
        .flatMap(schema => schemaParts(this.openapi, schema.properties?.op))
        .flatMap(schema => schema.enum || []).concat(this.remoteMode && Array.isArray(this.manifest?.query_capabilities?.filters)
          ? this.manifest.query_capabilities.filters : []))];
    }

    queryFilterFields(profile = this.queryProfile) {
      if (profile === "aggregate") return (this.aggregateFeatures?.fields || [])
        .filter(f => !f.collection && f.filterable).map(f => ({...f, path: f.path || f.id}));
      if (profile === "nested") return this.nestedDetailContext?.features.root_fields || [];
      return this.filterFields;
    }

    queryFilterOperators(field, profile = this.queryProfile) {
      const advertised = this.advertisedFilterOperators();
      const ops = profile === "flat" || !["nested", "aggregate"].includes(profile)
        ? operatorsForField(field, advertised) : field.operators || [];
      const supported = ops.filter(op => op !== "on" || TEMPORAL_TYPES.has(field.type) && advertised.includes("on"));
      // A publication may list on anywhere; the chooser places it after equals.
      if (supported.includes("on")) {const rest = supported.filter(op => op !== "on"); rest.splice(rest.indexOf("eq") + 1, 0, "on"); return rest;}
      return supported;
    }

    validatePeriodFilters(query, profile = this.queryProfile) {
      const fields = new Map(this.queryFilterFields(profile).map(f => [f.path, f]));
      const visit = filter => {
        if (!isPlainObject(filter)) return;
        for (const key of ["all", "any"]) if (Array.isArray(filter[key])) filter[key].forEach(visit);
        if (filter.not) visit(filter.not);
        if (filter.op !== "on") return;
        const field = fields.get(filter.field);
        if (!field || !this.queryFilterOperators(field, profile).includes("on")) throw new Error(`The on filter is not available for ${filter.field}.`);
        global.SelectoCanonicalClient.assertPeriodOn(filter.value, field.type);
      };
      if (Array.isArray(query?.filters)) query.filters.forEach(visit);
    }

    renderFilters(container = this.root.querySelector("[data-sac-filters]"), filters = this.state.filters, profile = "flat") {
      container.replaceChildren();
      const tones = pickTones(filters.map((filter) => filter.field));
      filters.forEach((filter) => {
        const field = this.queryFilterFields(profile).find(f => f.path === filter.field);
        if (!field) return;
        const row = element("article", "sac-filter-row");
        markPicked(row, field.path, tones);
        row.dataset.filterId = filter.id;
        row.dataset.filterProfile = profile;
        const heading = element("div", "sac-filter-heading");
        const copy = element("span", "sac-selected-copy");
        copy.append(element("strong", "", field.label));
        copy.append(element("code", "", fieldSignature(field)));
        const remove = element("button", "sac-icon-button", "×");
        remove.type = "button";
        remove.dataset.sacRemoveFilter = filter.id;
        remove.setAttribute("aria-label", `Remove ${field.label} filter`);
        heading.append(copy, remove);
        const controls = element("div", "sac-filter-controls");
        const operator = element("select", "");
        operator.dataset.sacFilterOp = "";
        operator.setAttribute("aria-label", `Filter mode for ${field.label}`);
        appendOptions(operator, this.queryFilterOperators(field, profile).map((op) => ({value: op, label: optionLabel(op)})), filter.op);
        controls.append(operator);
        if (!/^(is_null|not_null)$/.test(filter.op)) {
          controls.append(this.filterValueControl(filter, field, false));
          if (filter.op === "between") controls.append(this.filterValueControl(filter, field, true));
        }
        row.append(heading, controls);
        container.append(row);
      });
      if (!filters.length) container.append(element("p", "sac-muted", "Choose a field below to add a filter."));
    }

    dateShortcuts() {
      const schema = this.openapi && this.openapi.components && this.openapi.components.schemas
        && this.openapi.components.schemas.SelectoFilter;
      const advertised = schema && schema["x-selecto-date-shortcuts"];
      if (!Array.isArray(advertised)) return DATE_SHORTCUTS;
      const choices = advertised.filter((choice) => choice && typeof choice.id === "string")
        .map((choice) => [choice.group || "Periods", choice.id, choice.label || humanize(choice.id)]);
      return choices.length ? choices : DATE_SHORTCUTS;
    }

    renderFilterFieldList() {
      if (this.queryProfile === "aggregate") return this.renderAvailableFields("filter", this.queryFilterFields("aggregate").filter(f => this.queryFilterOperators(f, "aggregate").length));
      this.renderAvailableFields("filter", this.filterFields.filter((field) =>
        !field.pickerHidden));
    }

    filterValueControl(filter, field, end) {
      if (filter.op === "on") return this.periodControl(filter, field);
      let input;
      if (!end && Array.isArray(field.filterChoices)
        && ["eq", "ne", "in", "not_in"].includes(filter.op)) {
        input = element("select", "");
        const multiple = filter.op === "in" || filter.op === "not_in";
        input.multiple = multiple;
        if (multiple) input.size = Math.min(8, Math.max(3, field.filterChoices.length));
        else input.append(new Option("Choose a value", ""));
        const selected = String(filter.value || "").split(",").map((value) => value.trim());
        field.filterChoices.forEach((choice) => {
          input.append(new Option(choice.label, choice.value, false, selected.includes(choice.value)));
        });
        selected.filter(Boolean).forEach((value) => {
          if (!field.filterChoices.some((choice) => choice.value === value)) {
            input.append(new Option("Unavailable option", value, true, true));
          }
        });
      } else if (filter.op === "date_shortcut") {
        input = element("select", "");
        const groups = new Map();
        this.dateShortcuts().forEach(([group, value, label]) => {
          if (!groups.has(group)) {
            const optionGroup = document.createElement("optgroup");
            optionGroup.label = group;
            groups.set(group, optionGroup);
            input.append(optionGroup);
          }
          groups.get(group).append(new Option(label, value, false, value === filter.value));
        });
      } else if (field.type === "boolean" && filter.op !== "in") {
        input = element("select", "");
        appendOptions(input, [{value: "true", label: "True"}, {value: "false", label: "False"}], end ? filter.end : filter.value);
      } else {
        input = element("input", "");
        if (field.type === "epoch_datetime") {input.type = "number"; input.step = "1";}
        else if (TEMPORAL_TYPES.has(field.type)) input.type = field.type === "date" ? "date" : "datetime-local";
        else if (NUMERIC_TYPES.has(field.type) && filter.op !== "in") {
          input.type = "number";
          input.step = "any";
        }
        else input.type = "text";
        input.value = end ? filter.end : filter.value;
        input.placeholder = filter.op === "in" ? "comma-separated values" : (end ? "End" : "Value");
      }
      input.dataset[end ? "sacFilterEnd" : "sacFilterValue"] = "";
      input.setAttribute("aria-label", filter.op === "date_shortcut" ? `Quick period for ${field.label}` : (end ? "Filter end value" : "Filter value"));
      return input;
    }

    periodControl(filter, field) {
      const wrapper = element("div", "sac-period-control");
      wrapper.dataset.sacPeriod = "";
      const raw = typeof filter.value === "string" ? filter.value.replace(" ", "T") : "";
      const precision = this.periodPrecisions.get(filter) || ({4:"year",7:"month",10:"day",13:"hour",16:"minute"})[raw.length] || "day";
      const select = element("select", ""); select.dataset.sacPeriodPart = "precision";
      select.setAttribute("aria-label", `Period precision for ${field.label}`);
      appendOptions(select, ["year", "month", "day", ...(field.type === "date" ? [] : ["hour", "minute"])].map(value => ({value, label: humanize(value)})), precision);
      wrapper.append(select);
      const input = element("input", ""); input.dataset.sacPeriodPart = "value";
      input.setAttribute("aria-label", `Period ${precision} for ${field.label}`);
      input.type = ({year:"text",month:"month",day:"date",hour:"date",minute:"datetime-local"})[precision];
      if (precision === "year") {input.inputMode = "numeric"; input.pattern = "[0-9]{4}"; input.maxLength = 4; input.placeholder = "YYYY";}
      else {input.min = precision === "month" ? "0001-01" : precision === "minute" ? "0001-01-01T00:00" : "0001-01-01"; input.max = precision === "month" ? "9999-12" : precision === "minute" ? "9999-12-31T23:59" : "9999-12-31";}
      if (precision === "minute") input.step = "60";
      input.value = precision === "hour" ? raw.slice(0,10) : raw;
      wrapper.append(input);
      if (precision === "hour") {
        const hour = element("select", ""); hour.dataset.sacPeriodPart = "hour";
        hour.setAttribute("aria-label", `Period hour for ${field.label}`);
        appendOptions(hour, Array.from({length:24}, (_,n) => ({value:String(n).padStart(2,"0"),label:String(n).padStart(2,"0")})), raw.slice(11,13) || "00");
        wrapper.append(hour);
      }
      const hint = element("span", "sac-help"); hint.dataset.sacPeriodHint = ""; hint.setAttribute("aria-live", "polite");
      wrapper.append(hint); this.periodHint(wrapper, filter.value, field.type);
      return wrapper;
    }

    periodHint(wrapper, value, type) {
      const hint = wrapper.querySelector("[data-sac-period-hint]");
      try {
        const period = global.SelectoCanonicalClient.assertPeriodOn(value, type);
        const months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
        const label = period.length === 4 ? period : period.length === 7 ? `${months[+period.slice(5,7)-1]} ${period.slice(0,4)}`
          : `${+period.slice(8,10)} ${months[+period.slice(5,7)-1]} ${period.slice(0,4)}${period.length > 10 ? `, ${period.slice(11)}${period.length === 13 ? ":00 (hour)" : " (minute)"}` : ""}`;
        hint.textContent = `Matches ${label}, in the API's time zone`;
      } catch (_) {hint.textContent = value ? "Enter a valid calendar period." : "Choose a period, in the API's time zone.";}
    }

    editPeriod(target) {
      const wrapper = target.closest("[data-sac-period]"), row = target.closest("[data-filter-id]"), profile = row.dataset.filterProfile;
      const filters = profile === "nested" ? this.nestedState.intent.filters : profile === "aggregate" ? this.aggregateState.filters : this.state.filters;
      const filter = filters.find(f => f.id === row.dataset.filterId);
      const field = this.queryFilterFields(profile).find(f => (profile === "nested" ? f.id : f.path) === filter.field);
      const precision = wrapper.querySelector('[data-sac-period-part="precision"]').value;
      if (target.dataset.sacPeriodPart === "precision") {
        const raw = String(filter.value || "").replace(" ", "T");
        const expanded = `${raw.slice(0,4)}-${raw.slice(5,7) || "01"}-${raw.slice(8,10) || "01"}T${raw.slice(11,13) || "00"}:${raw.slice(14,16) || "00"}`;
        filter.value = raw ? expanded.slice(0, {year:4,month:7,day:10,hour:13,minute:16}[precision]) : "";
        this.periodPrecisions.set(filter, precision);
        wrapper.replaceChildren(...this.periodControl(filter, field).children);
      } else {
        const value = wrapper.querySelector('[data-sac-period-part="value"]').value;
        filter.value = precision === "hour" && value ? `${value}T${wrapper.querySelector('[data-sac-period-part="hour"]').value}` : value;
      }
      this.periodHint(wrapper, filter.value, field.type);
      if (profile === "nested") this.nestedChanged(() => {}, false);
      else if (profile === "aggregate") {this.cancelQuery(); this.state.response = null; this.clearQueryResult(); this.syncAggregateRequest();}
      else this.syncRequest(true);
      if (target.dataset.sacPeriodPart === "precision") wrapper.querySelector('[data-sac-period-part="value"]').focus();
    }

    renderOrders(container = this.root.querySelector("[data-sac-orders]"), orders = this.state.orders, fields = this.sortFields(), named = Boolean(this.state.ordering)) {
      container.replaceChildren();
      orders.forEach((order) => {
        const row = element("div", "sac-order-row");
        row.dataset.orderId = order.id;
        const field = element("select", "");
        field.dataset.sacOrderField = ""; field.setAttribute("aria-label", "Sort field");
        field.disabled = named;
        if (this.queryProfile === "aggregate") {
          fieldGroups(fields, this.contractName() || "Main record").forEach(([, group]) => {
            const options = element("optgroup", ""); options.label = group.label;
            group.fields.forEach(item => options.append(new Option(`${item.leafLabel || item.label} — ${item.path}`, item.path, false, item.path === order.field)));
            field.append(options);
          });
        } else {
          appendOptions(field, fields.map((item) => ({value: item.path, label: `${item.label} — ${item.path}`})), order.field);
        }
        const direction = element("select", "");
        direction.dataset.sacOrderDirection = ""; direction.setAttribute("aria-label", "Sort direction");
        direction.disabled = named;
        appendOptions(direction, [{value: "asc", label: "Ascending"}, {value: "desc", label: "Descending"}], order.direction);
        const remove = element("button", "sac-icon-button", "×");
        remove.type = "button";
        remove.disabled = named;
        remove.dataset.sacRemoveOrder = order.id;
        remove.setAttribute("aria-label", "Remove sorting");
        row.append(field, direction, remove);
        container.append(row);
      });
      if (named) container.append(element("p", "sac-help", "The named ordering replaces custom sort fields."));
      else if (!orders.length) container.append(element("p", "sac-muted", "No explicit ordering."));
    }

    // Fields that can be sorted on: the API refuses sortable: false.
    sortFields() {
      return this.fields.filter((field) => field.sortable !== false);
    }

    supportsAsOf(profile = this.queryProfile) {
      return this.asOfSchemas(profile).length > 0;
    }

    asOfSchemas(profile = this.queryProfile) {
      // Recursive v2 is a separate closed contract, without the v1 read clock.
      if (profile === "root" || profile === "aggregate" && this.aggregateFeatures?.supports?.as_of !== true) return [];
      const resource = profile === "flat" && this.state.queryMethod === "get" && this.resourcePath;
      const path = resource ? this.resourcePath : profile === "aggregate" ? this.aggregateQueryPath : this.queryPath;
      const pathSpec = this.openapi?.paths?.[path];
      const operation = pathSpec?.[resource ? "get" : "post"];
      if (resource) return [...(pathSpec?.parameters || []), ...(operation?.parameters || [])]
        .flatMap(item => schemaParts(this.openapi, item)).filter(item => item.in === "query" && item.name === "as_of").map(item => item.schema || {});
      const body = schemaParts(this.openapi, operation?.requestBody).find(item => item.content)?.content;
      const schemas = schemaParts(this.openapi, body?.["application/json"]?.schema);
      return schemas.flatMap(schema => [schema, ...schemaParts(this.openapi, schema.properties?.query)])
        .filter(schema => Object.hasOwn(schema.properties || {}, "as_of") && schema.properties.as_of !== false)
        .map(schema => schema.properties.as_of);
    }

    asOfTokens(profile = this.queryProfile) {
      if (!this.supportsAsOf(profile)) return [];
      const advertised = profile === "aggregate" ? this.aggregateFeatures?.supports?.as_of_tokens
        : this.asOfSchemas(profile).flatMap(schema => schemaParts(this.openapi, schema)).flatMap(schema => schema.enum || []);
      return global.SelectoCanonicalClient.AS_OF_TOKENS.filter(token => Array.isArray(advertised) && advertised.includes(token));
    }

    asOfDisplay(value, profile = this.queryProfile) {
      const resolved = this.resolvedAsOf;
      return asOfTokenLabel(value, resolved?.profile === profile && resolved.value === value ? resolved.date : "");
    }

    asOfValue(profile = this.queryProfile) {
      return profile === "nested" ? this.nestedState?.intent.as_of || ""
        : profile === "aggregate" ? this.aggregateState?.asOf || "" : this.state.asOf || "";
    }

    applyAsOf(query, value, profile = this.queryProfile) {
      if (value === "" || value === undefined) return;
      if (!this.supportsAsOf(profile)) throw new Error("This request schema does not publish as_of.");
      query.as_of = global.SelectoCanonicalClient.assertAsOf(value);
      if (asOfTokenLabel(value) && !this.asOfTokens(profile).includes(value)) throw new Error("This publication does not publish this as_of token. Choose a quick pick to use a fixed date.");
    }

    validateQueryContext(request, profile = this.queryProfile) {
      const query = request?.format ? request.query : request;
      this.validatePeriodFilters(query, profile);
      if (profile === "aggregate" && isPlainObject(query)) this.validateAggregateCapabilities(query);
      if (isPlainObject(query) && Object.hasOwn(query, "as_of")) {
        global.SelectoCanonicalClient.assertAsOf(query.as_of);
        this.applyAsOf({}, query.as_of, profile);
      }
    }

    renderTimezone() {
      const summary = this.root.querySelector("[data-sac-timezone-summary]");
      if (!summary) return;
      const zone = !String(this.state.timezone || "").trim() && this.resolvedTimezone;
      summary.hidden = !zone;
      summary.textContent = zone ? `Using ${zone}` : "";
    }

    renderAsOf(container, profile = this.queryProfile) {
      if (!container) return;
      container.replaceChildren();
      container.hidden = !this.supportsAsOf(profile);
      if (container.hidden) return;
      const value = this.asOfValue(profile), parts = asOfPickerParts(value);
      const control = element("div", "sac-as-of"); control.dataset.sacAsOfControl = profile;
      const row = element("div", "sac-inline-controls sac-as-of-fields");
      const field = (caption, part, type, initial) => {
        const label = element("label", "", caption), input = element(type === "select" ? "select" : "input", "");
        if (type !== "select") input.type = type;
        input.dataset.sacAsOf = profile; input.dataset.sacAsOfPart = part;
        input.setAttribute("aria-label", caption); input.value = initial;
        label.append(input); row.append(label); return input;
      };
      if (asOfTokenLabel(value)) {
        const input = field("As of date", "date", "text", this.asOfDisplay(value, profile));
        input.placeholder = "YYYY-MM-DD";
      } else if (!parts) {
        const input = field("As of (exact ISO value)", "text", "text", value);
        input.maxLength = 45;
      } else {
        const input = field("As of date", "date", "date", parts.day);
        input.min = "0001-01-01"; input.max = "9999-12-31";
        if (parts.time) {
          field("As of time", "time", "time", parts.time).step = "1";
          const remembered = this.asOfPickerModes[profile];
          const mode = remembered?.value === value ? remembered.mode : parts.offset === "Z" ? "utc" : "custom";
          const zone = field("Time zone", "zone", "select", mode);
          for (const [key, caption] of [["browser", "Browser offset"], ["utc", "UTC (Z)"], ["custom", "Explicit offset"]]) {
            const option = element("option", "", caption); option.value = key; zone.append(option);
          }
          zone.value = mode;
          const offset = field("UTC offset", "offset", "text", parts.offset);
          offset.maxLength = 6; offset.placeholder = "±HH:MM"; offset.readOnly = mode !== "custom";
        }
        const toggle = element("button", "sac-text-button", parts.time ? "Remove time" : "Add time");
        toggle.type = "button"; toggle.dataset.sacAsOfToggle = profile;
        row.append(toggle);
      }
      const today = element("button", "sac-text-button", "Today"); today.type = "button"; today.dataset.sacAsOfClear = profile;
      row.append(today);
      const summary = element("span", "sac-as-of-summary", this.asOfDisplay(value, profile) ? `As of ${this.asOfDisplay(value, profile)}` : asOfSummary(value));
      summary.dataset.sacAsOfSummary = ""; summary.setAttribute("role", "status");
      const picks = element("div", "sac-as-of-picks");
      for (const [key, caption, token] of AS_OF_QUICK_PICKS) {
        const button = element("button", "sac-text-button", caption);
        button.type = "button"; button.dataset.sacAsOfQuickPick = key; button.dataset.sacAsOfProfile = profile;
        button.setAttribute("aria-pressed", String(value === token));
        picks.append(button);
      }
      const help = asOfTokenLabel(value)
        ? "The host resolves this quick pick on every run. Type a date to use a fixed date. Today clears it."
        : parts
        ? "Optional. Today clears it and uses the host's clock. Weeks start on Monday."
        : "This value is kept exactly as imported because the date and time pickers cannot represent it. Edit the text to change it, or use a quick pick. Today clears it.";
      const fallback = this.asOfTokens(profile).length < AS_OF_QUICK_PICKS.length
        ? " Quick picks without host token support use the browser calendar and save a fixed date." : "";
      const zoneNote = this.asOfTokens(profile).length
        ? " Host quick picks use the query time zone: the host default or database zone when empty." : "";
      control.append(row, summary, picks, element("p", "sac-help", help + zoneNote + fallback));
      container.append(control);
    }

    refreshAsOf(control, profile, focusPart = "date") {
      const container = control.parentElement;
      this.renderAsOf(container, profile);
      container.querySelector(`[data-sac-as-of-part="${focusPart}"]`)?.focus();
    }

    editAsOf(target) {
      const profile = target.dataset.sacAsOf, part = target.dataset.sacAsOfPart;
      if (!part) return this.changeAsOf(target.value, profile);
      const control = target.closest("[data-sac-as-of-control]");
      const field = name => control.querySelector(`[data-sac-as-of-part="${name}"]`);
      let value = target.value;
      if (part !== "text") {
        const day = field("date").value, time = field("time"), zone = field("zone"), offset = field("offset");
        value = day;
        if (day && time) {
          offset.readOnly = zone.value !== "custom";
          if (zone.value === "browser") offset.value = asOfBrowserOffset(day, time.value);
          else if (zone.value === "utc") offset.value = "Z";
          else if (part === "zone" && offset.value === "Z") offset.value = "+00:00";
          // Native time inputs may omit :00 seconds. The wire form always includes them.
          const clock = /^\d{2}:\d{2}$/.test(time.value) ? `${time.value}:00` : time.value;
          // A missing explicit offset must stay invalid rather than becoming an offset-free timestamp.
          value = `${day}T${clock}${offset.value || " "}`;
          this.asOfPickerModes[profile] = {value, mode: zone.value};
        }
      }
      this.changeAsOf(value, profile);
      control.querySelector("[data-sac-as-of-summary]").textContent = asOfSummary(value);
      // A complete typed date replaces the symbolic label with the native picker.
      if (part === "date" && target.type === "text" && (!value || /^\d{4}-\d{2}-\d{2}$/.test(value))) {
        try {
          if (value) global.SelectoCanonicalClient.assertAsOf(value);
          this.refreshAsOf(control, profile);
        } catch { /* Keep incomplete/invalid text editable. */ }
      }
    }

    toggleAsOfTime(control, profile) {
      const date = control.querySelector('[data-sac-as-of-part="date"]');
      const time = control.querySelector('[data-sac-as-of-part="time"]');
      if (!date || !this.supportsAsOf(profile)) return;
      let value = date.value;
      if (!time) {
        const day = date.value || asOfDay(this.asOfNow());
        value = `${day}T00:00:00${asOfBrowserOffset(day, "00:00:00")}`;
        this.asOfPickerModes[profile] = {value, mode: "browser"};
      }
      this.changeAsOf(value, profile);
      this.refreshAsOf(control, profile, time ? "date" : "time");
    }

    changeAsOf(value, profile = this.queryProfile) {
      if (!this.supportsAsOf(profile)) return;
      this.resolvedAsOf = null;
      if (profile === "nested") this.nestedChanged(intent => {if (value) intent.as_of = value; else delete intent.as_of;}, false);
      else if (profile === "aggregate") {
        this.cancelQuery(); this.state.response = null; this.clearQueryResult();
        this.aggregateState.asOf = value; this.syncAggregateRequest();
      }
      else {this.state.asOf = value; this.syncRequest(true);}
    }

    filterPayloads(filter) {
      const field = this.filterFieldMap.get(filter.field);
      const payload = {field: filter.field, op: this.remoteMode && filter.op === "not_null" ? "is_not_null" : filter.op};
      if (filter.op === "on") {
        if (!this.queryFilterOperators(field).includes("on")) throw new Error(`The on filter is not available for ${filter.field}.`);
        payload.value = global.SelectoCanonicalClient.assertPeriodOn(filter.value, field.type);
        return [payload];
      }
      if (filter.op === "date_shortcut") {
        payload.value = filter.value;
        return [payload];
      }
      if (/^(is_null|not_null)$/.test(filter.op)) return [payload];
      if (filter.op === "in" || filter.op === "not_in") {
        payload.value = String(filter.value).split(",").map((value) => value.trim()).filter(Boolean);
      } else if (field && field.type === "boolean") {
        payload.value = String(filter.value) === "true";
      } else {
        payload.value = filter.value;
      }
      if (filter.op === "between") payload.end = filter.end;
      return [payload];
    }

    supportsOptionalDomainPin(profile = this.queryProfile) {
      if (profile === "aggregate") return this.aggregateFeatures?.supports?.optional_domain_pin === true;
      if (profile === "nested") return this.nestedDetailContext?.features?.supports?.optional_domain_pin === true;
      return profile === "flat" && this.remoteMode && this.manifest?.query_capabilities?.optional_domain_pin === true;
    }

    matchesPinEnvelope(payload) {
      const format = this.queryProfile === "aggregate" ? "selecto.explorer-query" : "selecto.remote-query";
      return payload.format === format && payload.format_version === 1;
    }

    flatRequestPinned(payload) {
      return Object.hasOwn(payload, "domain") || Object.hasOwn(payload, "publication") || payload.version === 2;
    }

    pinsDomain(profile = this.queryProfile) {
      return !this.supportsOptionalDomainPin(profile) || this.pinDomains?.[profile] === true;
    }

    renderDomainPin() {
      const control = this.root.querySelector("[data-sac-domain-pin-control]");
      if (!control) return;
      control.hidden = !["flat", "nested", "aggregate"].includes(this.queryProfile)
        || (this.queryProfile === "flat" && (!this.remoteMode || this.state.queryMethod === "get"));
      const checkbox = this.root.querySelector("[data-sac-pin-domain]");
      const optional = this.supportsOptionalDomainPin();
      checkbox.disabled = !optional;
      checkbox.checked = this.pinsDomain();
      this.root.querySelector("[data-sac-domain-pin-help]").textContent = optional
        ? "Protects against a field keeping its id but changing meaning. Use for integrations that must never run against a changed contract."
        : "This host does not advertise optional domain pins for this profile, so requests always include pins.";
    }

    buildPayload() {
      if (this.queryProfile === "nested") {
        if (this.nestedBlocked || !this.nestedState) throw new Error("Nested state remains blocked; restore valid bound state or explicitly start a new draft.");
        const context = this.nestedDetailContext;
        const query = global.SelectoExplorerClient.toNestedDetailQuery(this.nestedState.intent, context);
        this.validateQueryContext(query, "nested");
        return global.SelectoCanonicalClient.buildNestedDetailRequest(this.nestedState.intent.binding.fingerprint, query,
          {features: context.features, context: global.SelectoCanonicalClient.nestedDetailContext(context.features), pinDomain: this.pinsDomain()});
      }
      if (this.rootMode && !this.rootState) throw new Error("Root state remains blocked; restore valid bound state or explicitly select Flat Detail.");
      if (this.rootState && this.rootMode) {
        const query = global.SelectoExplorerClient.toRootPredicateQuery(this.rootState.intent,this.rootPredicateContext);
        return global.SelectoCanonicalClient.buildRootPredicateRequest(this.rootState.intent.binding.fingerprint,query,{features:this.rootPredicateContext.features});
      }
      const payload = {};
      if (this.state.mode === "select") {
        const selectedFields = this.state.selectedFields.map((selection) => {
          const alias = String(selection.alias || "").trim();
          const format = String(selection.format || "");
          const value = !alias && !format ? selection.field
            : Object.assign({field: selection.field}, alias ? {alias} : {}, format ? {format} : {});
          return {association: selection.field.split(".")[0], value};
        });
        const subtables = new Set(this.state.subtables);
        const grouped = new Map();
        payload.select = [];
        selectedFields.forEach((selection) => {
          if (!subtables.has(selection.association)) {
            payload.select.push(selection.value);
            return;
          }
          let group = grouped.get(selection.association);
          if (!group) {
            group = [];
            grouped.set(selection.association, group);
            payload.select.push(group);
          }
          group.push(selection.value);
        });
      }
      if (this.state.mode === "projection") payload.projection = this.state.projection;
      if (this.state.mode === "view") payload.view = this.state.view;
      if (this.state.segments.length) payload.segments = this.state.segments.slice();
      if (Object.keys(this.state.segmentChoices || {}).length) payload.segment_choices = {...this.state.segmentChoices};
      const specs = this.activeParameterSpecs();
      const parameters = {};
      Object.keys(specs).forEach((name) => {
        const value = this.state.parameters[name];
        if (value !== undefined && value !== "") parameters[name] = value;
      });
      if (Object.keys(parameters).length) payload.parameters = parameters;
      if (this.state.filters.length || this.remoteMode) payload.filters = this.state.filters.flatMap((filter) => this.filterPayloads(filter));
      if (this.state.ordering) payload.ordering = this.state.ordering;
      else if (this.state.orders.length || this.remoteMode) payload.order_by = this.state.orders.map((order) => ({field: order.field, direction: order.direction}));
      if (String(this.state.timezone || "").trim()) payload.timezone = String(this.state.timezone).trim();
      this.applyAsOf(payload, this.state.asOf, "flat");
      // The shared Detail adapter uses the protocol's array default. Keep
      // handoff intent identical while retaining the explicit object choice.
      if (!this.remoteMode || this.state.rowFormat !== "arrays") payload.row_format = this.state.rowFormat;
      payload.limit = Number.parseInt(this.state.limit, 10) || 0;
      payload.offset = Number.parseInt(this.state.offset, 10) || 0;
      return this.remoteMode
        ? global.SelectoCanonicalClient.buildRemoteRequest(this.pinsDomain("flat") ? this.manifest.domain.fingerprint : undefined, payload)
        : payload;
    }

    buildResourceRequest() {
      const errors = [];
      const id = String(this.state.resourceId || "").trim();
      const source = this.domain && this.domain.source || {};
      const primaryKey = source.primary_key || "id";
      const primaryType = source.columns && source.columns[primaryKey]
        && source.columns[primaryKey].type || "string";
      if (!id) errors.push("Resource ID is required.");
      else if (["integer", "int", "bigint"].includes(String(primaryType).toLowerCase())
        && !/^[1-9]\d*$/.test(id)) errors.push("Resource ID must be a positive integer.");
      const baseline = new Set(["id", "customer_reference", "aggregate_version"]);
      const fields = [];
      const seen = new Set();
      this.state.selectedFields.forEach((selection) => {
        const field = String(selection.field || "");
        if (!field || baseline.has(field) || seen.has(field)) return;
        seen.add(field);
        if (this.fieldTraversesManyPath(field)) {
          errors.push(`${field} crosses a to-many relationship; use POST query.`);
          return;
        }
        fields.push(field);
      });
      if (fields.length > 50) errors.push("GET resource allows at most 50 additional fields.");
      const dateFormat = String(this.state.dateFormat || "");
      if (dateFormat && !this.resourceDateFormats.values.includes(dateFormat)) {
        errors.push(`The API does not offer the date format ${dateFormat}.`);
      }
      const clock = {};
      try { if (this.supportsAsOf("flat")) this.applyAsOf(clock, this.state.asOf, "flat"); } catch (error) { errors.push(error.message); }
      let path = resourceRequestPath(this.resourcePath, id, fields, dateFormat);
      if (clock.as_of) path += `${path.includes("?") ? "&" : "?"}as_of=${encodeURIComponent(clock.as_of)}`;
      return {
        path: errors.length ? "" : path,
        fields,
        errors,
      };
    }

    chooserStateFromPayload(payload) {
      if (!isPlainObject(payload)) throw new Error("The request must be a JSON object.");
      if (payload.version === 2 && payload.domainId) payload = global.SelectoExplorerClient.flatSnapshotToRequest(payload);
      if (payload.schema === "selecto.spa.query-request/v1") {
        if (!this.explorerMetadata) throw new Error("This host does not advertise Explorer metadata for handoff.");
        payload = global.SelectoExplorerClient.toCanonicalQuery(payload, this.explorerMetadata);
      } else if (payload.format === "selecto.remote-query") {
        if (payload.format_version !== 1 || (Object.hasOwn(payload, "domain") ? !isPlainObject(payload.domain) || onlyKeys(payload.domain, ["fingerprint"]).length || payload.domain.fingerprint !== this.manifest.domain.fingerprint : !this.supportsOptionalDomainPin("flat"))) throw new Error("The request targets a different Domain fingerprint.");
        payload = payload.query;
      }
      const allowed = ["select", "projection", "view", "segments", "segment_choices", "parameters", "filters", "ordering", "order_by", "timezone", "row_format", "limit", "offset", "as_of"];
      const unknown = onlyKeys(payload, allowed);
      if (unknown.length) throw new Error(`Unsupported request properties: ${unknown.join(", ")}.`);
      const sources = ["select", "projection", "view"].filter((key) => Object.prototype.hasOwnProperty.call(payload, key));
      if (sources.length !== 1) throw new Error("Use exactly one of select, projection, or view.");
      if (Object.prototype.hasOwnProperty.call(payload, "ordering") && Object.prototype.hasOwnProperty.call(payload, "order_by")) {
        throw new Error("The chooser cannot use ordering and order_by together.");
      }

      const library = this.contractQueryLibrary();
      const draft = {
        mode: sources[0], selectedFields: [], configuredField: "",
        projection: "", view: "", segments: [], segmentChoices: {}, parameters: {}, filters: [],
        orders: [], ordering: "", timezone: "", asOf: "", rowFormat: "arrays", subtables: [],
        limit: 100, offset: 0,
      };
      let selectedId = this.nextSelectedFieldId;
      let filterId = this.nextFilterId;
      let orderId = this.nextOrderId;

      const parseSelection = (entry) => {
        let field;
        let alias = "";
        let format = "";
        if (typeof entry === "string") field = entry;
        else if (isPlainObject(entry)) {
          const extra = onlyKeys(entry, ["field", "alias", "format"]);
          if (extra.length) throw new Error(`Unsupported selected-field properties: ${extra.join(", ")}.`);
          field = entry.field;
          if (Object.prototype.hasOwnProperty.call(entry, "alias")) alias = entry.alias;
          if (Object.prototype.hasOwnProperty.call(entry, "format")) format = entry.format;
        } else throw new Error("Each selected field must be a field name or field configuration object.");
        if (typeof field !== "string" || !this.fieldMap.has(field)) throw new Error(`The chooser does not know the field ${JSON.stringify(field)}.`);
        if (typeof alias !== "string" || (alias && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias))) throw new Error(`The alias for ${field} is not representable.`);
        if (typeof format !== "string" || (format && !this.fieldFormats(this.fieldMap.get(field)).includes(format))) throw new Error(`The format for ${field} is not available in the chooser.`);
        return {id: String(selectedId++), field, alias, format};
      };

      if (draft.mode === "select") {
        if (!Array.isArray(payload.select) || !payload.select.length) throw new Error("select must be a non-empty array.");
        const nestedAssociations = new Set();
        const flatAssociations = new Set();
        payload.select.forEach((entry) => {
          if (!Array.isArray(entry)) {
            const selection = parseSelection(entry);
            draft.selectedFields.push(selection);
            flatAssociations.add(selection.field.split(".")[0]);
            return;
          }
          if (!entry.length) throw new Error("A subtable selection cannot be empty.");
          const selections = entry.map(parseSelection);
          const associations = new Set(selections.map((selection) => selection.field.split(".")[0]));
          if (associations.size !== 1 || selections.some((selection) => !selection.field.includes("."))) {
            throw new Error("Each subtable must contain fields from one direct relationship.");
          }
          const association = selections[0].field.split(".")[0];
          const specification = this.domain && this.domain.source && this.domain.source.associations && this.domain.source.associations[association];
          if (!specification || !associationIsMany(specification, this.domain.schemas || {})) throw new Error(`${association} is not an available to-many subtable.`);
          if (nestedAssociations.has(association)) throw new Error(`The chooser supports one ${association} subtable per request.`);
          nestedAssociations.add(association);
          draft.subtables.push(association);
          draft.selectedFields.push(...selections);
        });
        const mixed = Array.from(nestedAssociations).find((association) => flatAssociations.has(association));
        if (mixed) throw new Error(`The chooser cannot mix flat and subtable fields from ${mixed}.`);
      } else if (draft.mode === "projection") {
        if (typeof payload.projection !== "string" || !Object.prototype.hasOwnProperty.call(library.projections || {}, payload.projection)) {
          throw new Error("The chooser supports one published named projection.");
        }
        draft.projection = payload.projection;
      } else {
        if (typeof payload.view !== "string" || !Object.prototype.hasOwnProperty.call(library.views || {}, payload.view)) {
          throw new Error("The chooser only supports published named views.");
        }
        draft.view = payload.view;
      }

      if (payload.segments !== undefined) {
        if (!Array.isArray(payload.segments) || payload.segments.some((id) => typeof id !== "string" || !Object.prototype.hasOwnProperty.call(library.segments || {}, id))) {
          throw new Error("One or more named segments are not available in the chooser.");
        }
        if (new Set(payload.segments).size !== payload.segments.length) throw new Error("The chooser cannot represent repeated named segments.");
        draft.segments = payload.segments.slice();
      }
      if (payload.segment_choices !== undefined) {
        if (!isPlainObject(payload.segment_choices)) throw new Error("segment_choices must be a JSON object.");
        for (const [id, choice] of Object.entries(payload.segment_choices)) {
          const group = this.segmentGroups().find((entry) => entry.id === id);
          if (!group) throw new Error(`Unknown segment picker group ${id}.`);
          const belongs = (segment) => group.choices.some((entry) => entry.segment === segment);
          if (typeof choice !== "string" || (choice !== "" && !belongs(choice))) {
            throw new Error(`Invalid choice for segment picker group ${id}.`);
          }
          const selected = draft.segments.filter(belongs);
          if (choice !== "" && (selected.length > 1 || selected.some((segment) => segment !== choice))) {
            throw new Error(`Segment picker group ${id} disagrees with segments.`);
          }
          // The server removes all group segments for Off, even conflicting ones.
          draft.segments = draft.segments.filter((segment) => !belongs(segment));
          if (choice) draft.segments.push(choice);
        }
        draft.segmentChoices = {...payload.segment_choices};
      }
      const segmentConflict = this.conflictingSegmentGroup(this.effectiveSegmentIds(draft));
      if (segmentConflict) throw new Error(`${segmentConflict.label} allows only one choice.`);
      if (payload.parameters !== undefined) {
        if (!isPlainObject(payload.parameters)) throw new Error("parameters must be a JSON object.");
        const specs = segmentParameterSpecs(library, this.effectiveSegmentIds(draft));
        const unsupported = Object.keys(payload.parameters).filter((name) => !Object.prototype.hasOwnProperty.call(specs, name));
        if (unsupported.length) throw new Error(`Parameters not exposed by the selected segments: ${unsupported.join(", ")}.`);
        if (Object.values(payload.parameters).some((value) => value !== null && typeof value === "object")) throw new Error("The chooser only supports scalar parameter values.");
        draft.parameters = Object.assign({}, payload.parameters);
      }
      if (payload.filters !== undefined) {
        if (!Array.isArray(payload.filters)) throw new Error("filters must be an array.");
        draft.filters = payload.filters.map((filter) => {
          if (!isPlainObject(filter)) throw new Error("Each filter must be a JSON object.");
          if (this.remoteMode && filter.op === "is_not_null") filter = {...filter, op: "not_null"};
          const extra = onlyKeys(filter, ["field", "op", "value", "end"]);
          if (extra.length) throw new Error(`Unsupported filter properties: ${extra.join(", ")}.`);
          const field = this.filterFieldMap.get(filter.field);
          if (!field && this.fieldMap.has(filter.field)) throw new Error(`${filter.field} cannot be used in filters.`);
          if (!field) throw new Error(`The chooser does not know the filter field ${JSON.stringify(filter.field)}.`);
          if (typeof filter.op !== "string" || !this.queryFilterOperators(field, "flat").includes(filter.op)) throw new Error(`The ${filter.op} filter is not available for ${filter.field}.`);
          if (["in", "not_in"].includes(filter.op) && (!Array.isArray(filter.value) || filter.value.some((value) => typeof value !== "string"))) throw new Error("The chooser supports membership-filter values as an array of strings.");
          if (!/^(is_null|not_null)$/.test(filter.op) && !Object.prototype.hasOwnProperty.call(filter, "value")) throw new Error(`The ${filter.op} filter requires a value.`);
          if (filter.op === "between" && !Object.prototype.hasOwnProperty.call(filter, "end")) throw new Error("A between filter requires an end value.");
          if (filter.op === "on") filter = {...filter, value: global.SelectoCanonicalClient.assertPeriodOn(filter.value, field.type)};
          return {
            id: String(filterId++), field: filter.field, op: filter.op,
            value: ["in", "not_in"].includes(filter.op) ? filter.value.join(", ") : (filter.value === undefined ? "" : filter.value),
            end: filter.end === undefined ? "" : filter.end,
          };
        });
      }
      if (payload.ordering !== undefined) {
        if (typeof payload.ordering !== "string" || !Object.prototype.hasOwnProperty.call(library.orderings || {}, payload.ordering)) throw new Error("The named ordering is not available in the chooser.");
        draft.ordering = payload.ordering;
      }
      if (payload.order_by !== undefined) {
        if (!Array.isArray(payload.order_by)) throw new Error("order_by must be an array.");
        draft.orders = payload.order_by.map((order) => {
          if (!isPlainObject(order) || onlyKeys(order, ["field", "direction"]).length || !this.fieldMap.has(order.field) || ![undefined, "asc", "desc"].includes(order.direction)) {
            throw new Error("Each custom ordering needs a known field and an asc or desc direction.");
          }
          if (this.fieldMap.get(order.field).sortable === false) throw new Error(`${order.field} cannot be used for sorting.`);
          return {id: String(orderId++), field: order.field, direction: order.direction === undefined ? "asc" : order.direction};
        });
      }
      if (payload.as_of !== undefined) {
        this.validateQueryContext(payload, "flat");
        draft.asOf = payload.as_of;
      }
      if (payload.timezone !== undefined) {
        if (typeof payload.timezone !== "string") throw new Error("timezone must be a string.");
        draft.timezone = payload.timezone;
      }
      if (payload.row_format !== undefined) {
        if (!["arrays", "objects"].includes(payload.row_format)) throw new Error("row_format must be arrays or objects.");
        draft.rowFormat = payload.row_format;
      }
      [["limit", 100], ["offset", 0]].forEach(([name, fallback]) => {
        if (payload[name] === undefined) return;
        if (!Number.isInteger(payload[name]) || payload[name] < 0) throw new Error(`${name} must be a non-negative integer.`);
        draft[name] = payload[name];
      });
      return {draft, counters: {selectedId, filterId, orderId}};
    }

    loadPayloadIntoChooser(payload) {
      if (payload.format === "selecto.explorer-query") return this.loadAggregatePayload(payload);
      if (payload.format === "selecto.remote-query" && (this.queryProfile === "nested"
          || this.nestedDetailContext && payload.query?.select?.some(Array.isArray))) return this.loadNestedPayload(payload);
      const converted = this.chooserStateFromPayload(payload);
      (this.pinDomains ??= {}).flat = this.flatRequestPinned(payload);
      Object.assign(this.state, converted.draft, {rawDirty: false});
      this.nextSelectedFieldId = converted.counters.selectedId;
      this.nextFilterId = converted.counters.filterId;
      this.nextOrderId = converted.counters.orderId;
      return this.state;
    }

    loadNestedPayload(payload) {
      const context = this.nestedDetailContext;
      const parsed = global.SelectoCanonicalClient.parseNestedDetailRequestText(JSON.stringify(payload), {
        features: context.features, context: global.SelectoCanonicalClient.nestedDetailContext(context.features),
      }).request;
      if (payload.request_id !== undefined) throw new Error("Request IDs stay in manual JSON mode.");
      const query = parsed.query;
      this.validateQueryContext(query, "nested");
      if (query.timezone !== "UTC") throw new Error("The nested chooser requires explicit timezone UTC.");
      const intent = global.SelectoExplorerClient.createNestedDetailIntent(context.features);
      const roots = new Map(context.features.root_fields.map(field => [field.path, field.id]));
      const children = new Map(context.features.collections[0].fields.map(field => [field.path, field.id]));
      intent.select = query.select.map(slot => Array.isArray(slot) ? slot.map(path => children.get(path)) : roots.get(slot));
      intent.filters = (query.filters || []).map((filter, index) => ({id: `import-${index}`, field: roots.get(filter.field), op: filter.op,
        ...(Object.hasOwn(filter, "value") ? {value: typeof filter.value === "number" ? String(filter.value) : filter.value} : {})}));
      intent.order_by = (query.order_by || []).map(order => ({field: roots.get(order.field), direction: order.direction}));
      intent.limit = query.limit ?? context.features.defaults.limit;
      intent.offset = query.offset ?? context.features.defaults.offset;
      intent.row_format = query.row_format || "arrays";
      if (query.as_of !== undefined) intent.as_of = query.as_of;
      global.SelectoExplorerClient.assertNestedDetailIntent(intent, context);
      (this.pinDomains ??= {}).nested = Object.hasOwn(payload, "domain");
      this.nestedState = {format: "selecto.nested-detail-state", format_version: 1, intent};
      this.queryProfile = "nested"; this.nestedBlocked = false; this.nestedInitialError = null; this.state.rawDirty = false;
      return this.nestedState;
    }

    // Explorer's closed query contract; imported options without chooser controls
    // live in the draft and are validated before being emitted again.
    aggregateImportedOptions(query, state) {
      const fail = () => { throw new Error("Unsupported aggregate chooser properties."); };
      const supports = this.aggregateFeatures.supports || {};
      const retained = {};
      if (query.select?.length > (this.aggregateFeatures.limits?.max_select ?? Infinity)) fail();
      const keys = ["row_format", "timezone", "count", "complete", "segments", "parameters", "export"];
      for (const key of keys) if (Object.hasOwn(query, key)) retained[key] = structuredClone(query[key]);
      if (Object.hasOwn(query, "row_format") && !["arrays", "objects"].includes(query.row_format)) fail();
      if (Object.hasOwn(query, "timezone")) {
        try { global.SelectoCanonicalClient.assertTimezone(query.timezone); } catch (_) { fail(); }
      }
      if (Object.hasOwn(query, "count") && (!["none", "exact"].includes(query.count) || query.count === "exact" && !supports.count_exact)) fail();
      for (const key of ["rollup", "cube", "complete"]) if (Object.hasOwn(query, key)) {
        if (typeof query[key] !== "boolean") fail();
        if (query[key] === false) retained[key] = false;
      }
      if (query.complete === true && (!supports.grid || !state.groupBy.length || state.offset || ["rollup", "sets"].includes(state.grouping))) fail();
      if (Object.hasOwn(query, "segments")) {
        const published = this.aggregateFeatures.query_library?.segments;
        if (!Array.isArray(query.segments) || query.segments.some(name => typeof name !== "string" || !name
            || Array.isArray(published) && !published.some(segment => segment.name === name))) fail();
      }
      if (Object.hasOwn(query, "parameters") && !isPlainObject(query.parameters)) fail();
      if (query.timezone && query.timezone !== "UTC" && supports.timezones === "utc") {
        const fields = [...this.aggregateFeatures.fields, ...this.aggregateFields(state.retarget)];
        const converts = entry => isPlainObject(entry) && fields.some(field => field.id === entry.field && field.type === "utc_datetime")
          && (Object.hasOwn(entry, "format") || entry.buckets && entry.buckets.kind !== "numeric" || entry.op === "date_shortcut");
        const nodes = [...(query.filters || [])];
        while (nodes.length) { const node = nodes.shift(); if (converts(node)) fail(); if (Array.isArray(node.any || node.all)) nodes.push(...(node.any || node.all)); }
        if ([...(query.select || []), ...(query.group_by || [])].some(converts)) fail();
      }
      if (Object.hasOwn(query, "export") && query.export !== null) {
        const spec = query.export;
        if (!isPlainObject(spec) || onlyKeys(spec, ["all_rows", "shape"]).length || spec.all_rows !== true
            || Object.hasOwn(spec, "shape") && !["rows", "grid"].includes(spec.shape) || !supports.export?.length) fail();
        if (spec.shape === "grid" && (state.groupBy.length !== 2 || state.aggregates.length !== 1
            || state.aggregates[0].fn === "bucket_count" || state.grouping !== "none")) fail();
      }
      return retained;
    }

    aggregateImportedBuckets(spec, field, allowStep) {
      const fail = () => { throw new Error("Unsupported aggregate selection."); };
      if (!this.aggregateFeatures.supports.buckets || !isPlainObject(spec)
          || !["numeric", "year", "elapsed_days", "relative_days"].includes(spec.kind)
          || !(field.buckets || []).includes(spec.kind)
          || !(spec.kind === "numeric" ? ["integer", "decimal"] : ["date", "naive_datetime", "utc_datetime"]).includes(field.type)) fail();
      if (Object.hasOwn(spec, "step")) {
        if (!allowStep || onlyKeys(spec, ["kind", "step"]).length || !["numeric", "year"].includes(spec.kind)
            || !Number.isInteger(spec.step) || spec.step < 1 || spec.step > 1000000000) fail();
      } else {
        if (onlyKeys(spec, ["kind", "ranges"]).length || !Array.isArray(spec.ranges) || !spec.ranges.length
            || spec.ranges.length > (this.aggregateFeatures.limits?.max_buckets ?? 20)) fail();
        const labels = new Set();
        spec.ranges.forEach(range => {
          if (!isPlainObject(range) || onlyKeys(range, ["min", "max", "label"]).length
              || range.min == null && range.max == null
              || [range.min, range.max].some(value => value != null && (!Number.isSafeInteger(value) || String(Math.abs(value)).length > 15))
              || range.min != null && range.max != null && range.min > range.max
              || typeof range.label !== "string" || !range.label || [...range.label].length > 80
              || /[\u0000-\u001f\u007f-\u009f]/.test(range.label) || range.label === "Other" || labels.has(range.label)) fail();
          labels.add(range.label);
        });
      }
    }

    aggregateImportedSelection(item, target = this.aggregateState?.retarget) {
      const fail = () => { throw new Error("Unsupported aggregate selection."); };
      if (!isPlainObject(item)) fail();
      const fn = item.aggregate;
      const allowed = ["aggregate", "field", "alias", ...(fn === "sum" ? ["ignore_nulls"] : []), ...(fn === "bucket_count" ? ["buckets"] : [])];
      if (onlyKeys(item, allowed).length || ![...AGGREGATE_FUNCTIONS, "bucket_count"].includes(fn)
          || typeof item.alias !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(item.alias)) fail();
      const field = this.aggregateFields(target).find(field => field.id === item.field);
      if (Object.hasOwn(item, "field") && (!field || field.collection) || !Object.hasOwn(item, "field") && fn !== "count") fail();
      if (fn === "bucket_count") this.aggregateImportedBuckets(item.buckets, field, false);
      else if (field && !this.aggregateMeasureFields(fn, target).some(candidate => candidate.id === field.id)) fail();
      if (["true_count", "false_count", "true_percentage"].includes(fn) && this.aggregateFeatures.supports.boolean_aggregates === false) fail();
      if (Object.hasOwn(item, "ignore_nulls") && item.ignore_nulls !== "auto") fail();
      const retained = Object.fromEntries(["ignore_nulls", "buckets"].filter(key => Object.hasOwn(item, key)).map(key => [key, structuredClone(item[key])]));
      return {fn, field: item.field || "", alias: item.alias, ...(Object.keys(retained).length ? {retained} : {})};
    }

    aggregateImportedGroup(entry, target = this.aggregateState?.retarget) {
      if (typeof entry === "string") {
        if (!this.aggregateGroupFields(target).some(field => field.id === entry)) throw new Error("Unsupported aggregate selection.");
        return entry;
      }
      const fail = () => { throw new Error("Unsupported aggregate selection."); };
      if (!isPlainObject(entry) || onlyKeys(entry, ["field", "alias", "format", "buckets"]).length
          || typeof entry.alias !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(entry.alias)
          || Object.hasOwn(entry, "format") === Object.hasOwn(entry, "buckets")) fail();
      const field = this.aggregateGroupFields(target).find(field => field.id === entry.field);
      if (!field) fail();
      if (Object.hasOwn(entry, "format")) {
        if (!this.aggregateFeatures.supports.group_formats || !(field.group_formats || []).includes(entry.format)) fail();
      } else this.aggregateImportedBuckets(entry.buckets, field, true);
      return entry.alias;
    }

    aggregateSelectedGroupFields() {
      const configured = (this.aggregateState?.groupEntries || []).map(entry => {
        const field = this.aggregateGroupFields().find(field => field.id === entry.field);
        const format = entry.format || entry.buckets.kind;
        return {...field, id: entry.alias, label: `${field?.label || entry.field} (${format})`,
          leafLabel: `${field?.leafLabel || field?.label || entry.field} (${format})`, sortable: true};
      });
      return [...this.aggregateGroupFields().filter(field => !configured.some(group => group.id === field.id)), ...configured];
    }

    aggregateImportedFilter(node, depth = 0, leaves = {count: 0}) {
      const fail = () => { throw new Error("Unsupported aggregate filter."); };
      if (!isPlainObject(node)) fail();
      if (Object.hasOwn(node, "any") || Object.hasOwn(node, "all")) {
        const key = Object.hasOwn(node, "any") ? "any" : "all";
        if (!this.aggregateFeatures.supports.recursive_filters || onlyKeys(node, [key]).length
            || !Array.isArray(node[key]) || !node[key].length || depth >= (this.aggregateFeatures.limits?.max_filter_depth ?? 3)) fail();
        node[key].forEach(child => this.aggregateImportedFilter(child, depth + 1, leaves));
        return;
      }
      if (++leaves.count > (this.aggregateFeatures.limits?.max_filters ?? 20)) fail();
      const field = this.queryFilterFields("aggregate").find(field => field.path === node.field);
      if (!field) fail();
      if (Object.hasOwn(node, "format")) {
        if (onlyKeys(node, ["field", "format", "op", "value"]).length || !this.aggregateFeatures.supports.group_formats
            || !(field.group_formats || []).includes(node.format) || !["eq", "is_null"].includes(node.op)
            || (node.op === "eq" ? typeof node.value !== "string" : Object.hasOwn(node, "value"))) fail();
        return;
      }
      if (onlyKeys(node, ["field", "op", "value", "end"]).length || !this.queryFilterOperators(field, "aggregate").includes(node.op)) fail();
      if (["is_null", "not_null"].includes(node.op)) {
        if (Object.hasOwn(node, "value") || Object.hasOwn(node, "end")) fail();
      } else if (["in", "not_in"].includes(node.op)) {
        if (!Array.isArray(node.value) || !node.value.length || node.value.length > (this.aggregateFeatures.limits?.max_filter_values ?? 100) || Object.hasOwn(node, "end")) fail();
      } else if (node.op === "between") {
        if (!Object.hasOwn(node, "value") || !Object.hasOwn(node, "end")) fail();
      } else if (!Object.hasOwn(node, "value") || Object.hasOwn(node, "end")) fail();
      if (node.op === "on") global.SelectoCanonicalClient.assertPeriodOn(node.value, field.type);
      else if (node.op === "date_shortcut") { if (!(field.date_shortcuts || []).includes(node.value)) fail(); }
      else if (!["is_null", "not_null"].includes(node.op)) {
        const values = ["in", "not_in"].includes(node.op) ? node.value : node.op === "between" ? [node.value, node.end] : [node.value];
        values.forEach(value => {
          if (value === null || typeof value === "object" || value === undefined) fail();
          if (field.type === "integer" && (!Number.isSafeInteger(value) || String(Math.abs(value)).length > 15)) fail();
          else if (field.type === "decimal" && !(typeof value === "number" && Number.isFinite(value) || typeof value === "string" && /^-?[0-9]{1,30}(\.[0-9]{1,30})?$/.test(value))) fail();
          else if (field.type === "boolean" && typeof value !== "boolean") fail();
          else if (!["integer", "decimal", "boolean", "epoch_datetime"].includes(field.type) && typeof value !== "string") fail();
          if (["date", "naive_datetime", "utc_datetime"].includes(field.type)) {
            if (field.type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(value)
                || field.type === "naive_datetime" && !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d{1,9})?$/.test(value)
                || field.type === "utc_datetime" && !/T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) fail();
            try { global.SelectoCanonicalClient.assertAsOf(value.replace(" ", "T")); } catch (_) { fail(); }
          }
        });
      }
    }

    aggregateEquivalentQuery(query) {
      const normalized = structuredClone(query);
      // Only contract-defined defaults are comparable with their omission.
      // The host's default limit is not published, so never infer one here.
      const defaults = {offset: 0, row_format: "arrays", count: "none", rollup: false, cube: false, complete: false,
        filters: [], order_by: [], segments: [], parameters: {}};
      for (const [key, value] of Object.entries(defaults)) if (JSON.stringify(normalized[key]) === JSON.stringify(value)) delete normalized[key];
      if (Array.isArray(normalized.order_by)) normalized.order_by.forEach(order => { if (order.direction === "asc") delete order.direction; });
      const sort = value => Array.isArray(value) ? value.map(sort) : isPlainObject(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sort(value[key])])) : value;
      return JSON.stringify(sort(normalized));
    }

    loadAggregatePayload(payload) {
      const features = this.aggregateFeatures;
      if (!features || payload.format_version !== 1
          || (Object.hasOwn(payload, "domain") ? payload.domain?.fingerprint !== features.domain.fingerprint : !this.supportsOptionalDomainPin("aggregate"))
          || (Object.hasOwn(payload, "features") ? payload.features?.revision !== features.revision : !this.supportsOptionalDomainPin("aggregate"))) throw new Error("The aggregate request does not match the published features.");
      if (onlyKeys(payload, ["format", "format_version", "domain", "features", "query", "request_id"]).length
          || (Object.hasOwn(payload, "domain") && onlyKeys(payload.domain, ["fingerprint"]).length) || (Object.hasOwn(payload, "features") && onlyKeys(payload.features, ["revision"]).length)) throw new Error("Unsupported aggregate envelope properties.");
      const query = payload.query;
      if (!isPlainObject(query) || onlyKeys(query, ["select", "group_by", "rollup", "cube", "grouping_sets", "limit", "offset", "as_of", "filters", "order_by", "row_format", "timezone", "count", "complete", "segments", "parameters", "export", "retarget", "pivot", "subtotal_position"]).length) throw new Error("Unsupported aggregate chooser properties.");
      this.validateQueryContext(query, "aggregate");
      const state = this.newAggregateState();
      if (Object.hasOwn(query, "retarget")) {
        if (typeof query.retarget !== "string" || !this.aggregateTargets().some(target => target.path === query.retarget)) throw new Error("Retarget is not published.");
        state.retarget = query.retarget;
      }
      for (const key of ["pivot", "subtotal_position"]) if (Object.hasOwn(query, key)) state[key] = structuredClone(query[key]);
      if (query.filters !== undefined) {
        if (!Array.isArray(query.filters)) throw new Error("filters must be an array.");
        state.filtersPresent = true;
        const leaves = {count: 0};
        state.filters = query.filters.map((f, i) => {
          this.aggregateImportedFilter(f, 0, leaves);
          if (f.any || f.all || f.format) return {id:`aggregate-${i}`, retained:structuredClone(f)};
          return {id:`aggregate-${i}`,field:f.field,op:f.op,value:["in","not_in"].includes(f.op) ? f.value.join(", ") : f.value,end:f.end,
            imported: {wire:structuredClone(f), value:["in","not_in"].includes(f.op) ? f.value.join(", ") : f.value, end:f.end, op:f.op}};
        });
      }
      if (query.order_by !== undefined) {
        if (!Array.isArray(query.order_by) || query.order_by.some(order => !isPlainObject(order) || onlyKeys(order, ["field", "direction"]).length)) throw new Error("Unsupported aggregate ordering.");
        state.orders = query.order_by.map((order, i) => ({id: `aggregate-order-${i}`, direction:"asc", ...order}));
        state.ordersPresent = true;
      }
      if (query.group_by !== undefined && (!Array.isArray(query.group_by) || !query.group_by.length)) throw new Error("Aggregate selection and groups must be arrays.");
      state.groupBy = (query.group_by || []).map(entry => this.aggregateImportedGroup(entry, state.retarget || ""));
      state.groupEntries = (query.group_by || []).filter(isPlainObject).map(entry => structuredClone(entry));
      state.groupSelections = [];
      if (!Array.isArray(query.select)) throw new Error("Aggregate selection and groups must be arrays.");
      state.selectionLayout = [];
      state.aggregates = [];
      query.select.forEach(item => {
        if (isPlainObject(item) && Object.hasOwn(item, "aggregate")) {
          state.aggregates.push(this.aggregateImportedSelection(item, state.retarget || "")); state.selectionLayout.push("measure");
        } else {
          const id = typeof item === "string" ? item : isPlainObject(item) && !onlyKeys(item, ["group"]).length ? item.group
            : isPlainObject(item) && !onlyKeys(item, ["field"]).length ? item.field : null;
          const validGroup = isPlainObject(item) && Object.hasOwn(item, "group")
            ? state.groupEntries.some(entry => entry.alias === id) : (query.group_by || []).includes(id);
          if (!validGroup || !state.groupBy.includes(id) || state.groupSelections.some(entry => entry.id === id)) throw new Error("Unsupported aggregate selection.");
          state.groupSelections.push({id, selection:structuredClone(item)}); state.selectionLayout.push("group");
        }
      });
      if (state.groupSelections.length !== state.groupBy.length) throw new Error("Unsupported aggregate selection.");
      state.selectGroupOrder = state.groupSelections.map(entry => entry.id);
      if ([query.rollup === true, query.cube === true, Object.hasOwn(query, "grouping_sets")].filter(Boolean).length > 1) throw new Error("Choose one subtotal mode.");
      state.grouping = query.rollup === true ? "rollup" : query.cube === true ? "cube" : query.grouping_sets ? "sets" : "none";
      if (state.grouping !== "none" && !this.aggregateGroupingModes().some(mode => mode.value === state.grouping)) throw new Error("Subtotal mode is not published.");
      if (query.grouping_sets) {
        if (!Array.isArray(query.grouping_sets) || query.grouping_sets.some(set => !Array.isArray(set) || set.some(i => !Number.isInteger(i) || i < 0 || i >= state.groupBy.length))) throw new Error("Invalid grouping sets.");
        state.sets = query.grouping_sets.map(set => set.slice().sort((a, b) => a - b).join(","));
        if (query.grouping_sets.some(set => new Set(set).size !== set.length) || new Set(state.sets.map(set => set.split(",").sort().join(","))).size !== state.sets.length) throw new Error("Invalid grouping sets.");
        state.importedSets = {wire:structuredClone(query.grouping_sets), keys:state.sets.slice(), groups:state.groupBy.slice()};
      }
      state.limit = query.limit ?? state.limit; state.offset = query.offset ?? 0; state.asOf = query.as_of || "";
      for (const key of ["limit", "offset"]) if (Object.hasOwn(query, key) && (!Number.isSafeInteger(query[key]) || query[key] < 0)) throw new Error("Unsupported aggregate chooser properties.");
      state.importedPage = {limit:Object.hasOwn(query, "limit"), initialLimit:state.limit, offset:Object.hasOwn(query, "offset")};
      state.retainedQuery = this.aggregateImportedOptions(query, state);
      if (Object.hasOwn(payload, "request_id")) {
        if (typeof payload.request_id !== "string" || !payload.request_id || [...payload.request_id].length > 128) throw new Error("Unsupported aggregate envelope properties.");
        state.requestId = payload.request_id;
      }
      const previous = this.aggregateState;
      this.aggregateState = state;
      let model;
      try { model = this.buildAggregateRequest(); } catch (error) { this.aggregateState = previous; throw error; }
      // Retained settings participate in the complete intent comparison.
      if (model.errors.length || this.aggregateEquivalentQuery(model.request.query) !== this.aggregateEquivalentQuery(query)) {
        this.aggregateState = previous;
        throw new Error(model.errors.join(" ") || "The aggregate chooser cannot retain the complete request.");
      }
      (this.pinDomains ??= {}).aggregate = Object.hasOwn(payload, "domain") || Object.hasOwn(payload, "features");
      this.queryProfile = "aggregate"; this.state.rawDirty = false;
      return state;
    }

    setImportMessage(message, kind, error) {
      const target = this.root.querySelector("[data-sac-import-message]");
      if (!target) return;
      target.textContent = message || "";
      target.dataset.kind = kind || "";
      target.hidden = !message;
      setNestedRefusal(target, message && kind === "error" ? error : null);
    }

    nestedDiscoveryFailure(error) {
      const client = global.SelectoCanonicalClient;
      if (error instanceof client.CanonicalHttpError && error.status === 401 && error.code === "authentication_required") return client.markNestedDetailRefusal(error, "authentication-required");
      if (error instanceof client.CanonicalWireError) return client.markNestedDetailRefusal(error, "nested-unavailable");
      return error;
    }

    async freshNestedContext(signal, domainId = this.nestedState?.intent.binding.domain_id || this.nestedDomainId) {
      if (!this.explorerClient || !domainId) throw nestedError("Complete nested Detail unavailable on this publication.", "nested-unavailable");
      if (this.nestedDomainId && domainId !== this.nestedDomainId) throw nestedError("Nested state belongs to a different Console domain.", "stale-nested-context");
      return this.explorerClient.getNestedDetailContext(domainId, {signal});
    }

    retainProfileDraft() {
      const editor = this.root.querySelector("[data-sac-request]");
      this.profileDrafts[this.queryProfile] = {raw: editor?.value || "", rawDirty: this.state.rawDirty,
        ...(this.queryProfile === "flat" ? {state: structuredClone(this.state)} : {})};
    }

    renderQuerySections() {
      const request = this.root.querySelector("[data-sac-request-section]");
      if (!request) return;
      this.renderDomainPin();
      const flat = this.queryProfile === "flat";
      const chooser = flat || this.queryProfile === "aggregate";
      const method = this.root.querySelector("[data-sac-query-method-group]");
      method.hidden = !flat || !this.resourcePath;
      request.hidden = method.hidden && !this.root.querySelector("[data-sac-root-mode]");
      this.root.querySelector("[data-sac-data-card]").hidden = !chooser;
      this.root.querySelectorAll("[data-sac-post-query-card]").forEach((card) => {
        card.hidden = !chooser || (flat && this.state.queryMethod === "get" && Boolean(this.resourcePath));
      });
      let step = 0;
      this.root.querySelectorAll("[data-sac-query-step]").forEach((card) => {
        card.querySelector(".sac-step").textContent = card.hidden ? "" : String(++step);
      });
    }

    applyQueryProfile() {
      const nested = this.queryProfile === "nested";
      this.rootMode = this.queryProfile === "root";
      const selector = this.root.querySelector("[data-sac-root-mode]"); if (selector) selector.value = this.queryProfile;
      const method = this.root.querySelector("[data-sac-query-method-badge]"); if (method && nested) method.textContent = "POST";
      if (this.queryProfile === "aggregate") {
        if (method) method.textContent = "POST";
        const path = this.root.querySelector("[data-sac-query-path]"); if (path) path.textContent = this.aggregateQueryPath;
        const editor = this.root.querySelector("[data-sac-request]"); if (editor) editor.readOnly = false;
      }
      this.renderQuerySections();
      const panel = this.root.querySelector("[data-sac-nested-builder]"); if (panel) panel.hidden = !nested;
      const aggregate = this.queryProfile === "aggregate";
      for (const name of ["data", "constraints", "page"]) {
        const detail = this.root.querySelector(`[data-sac-detail-${name}]`); if (detail) detail.hidden = aggregate;
      }
      for (const name of ["data", "page"]) {
        const slot = this.root.querySelector(`[data-sac-aggregate-${name}]`); if (slot) slot.hidden = !aggregate;
      }
      const dataHeading = this.root.querySelector("[data-sac-data-heading]"); if (dataHeading) dataHeading.textContent = aggregate ? "Group & measure" : "Choose data";
      const pageHeading = this.root.querySelector("[data-sac-page-heading]"); if (pageHeading) pageHeading.textContent = aggregate ? "Subtotals & page" : "Order & page";
      if (!aggregate) {
        for (const card of ["data", "constrain", "page"]) {
          const error = this.root.querySelector(`[data-sac-aggregate-errors="${card}"]`); if (error) error.hidden = true;
        }
        const sort = this.root.querySelector("[data-sac-add-order]"); if (sort) {sort.hidden = false; sort.disabled = false;}
      }
      const actions = this.root.querySelector("[data-sac-post-editor-actions]"); if (actions) actions.hidden = this.queryProfile === "root";
      const link = this.root.querySelector("[data-sac-copy-link]"); if (link) link.hidden = !["flat", "nested", "aggregate"].includes(this.queryProfile);
      if (nested) this.renderNestedBuilder();
    }

    async selectQueryProfile(value, fresh = false) {
      if (!["flat", "root", "nested", "aggregate"].includes(value)) throw new Error("Unknown query profile.");
      this.retainProfileDraft();
      if (this.queryProfile === "aggregate" && value !== "aggregate") {
        // An incomplete aggregate draft disables Run; other profiles decide for themselves.
        const run = this.root.querySelector("[data-sac-run]"); if (run) run.disabled = false;
      }
      if (fresh) delete this.profileDrafts[value];
      if (fresh && value === "nested") this.nestedInitialError = null;
      this.cancelQuery();
      this.rootRestoreSequence = (this.rootRestoreSequence || 0) + 1;
      const sequence = this.nestedRestoreSequence = (this.nestedRestoreSequence || 0) + 1;
      this.queryProfile = value;
      this.blockedInitialRequestText = null;
      this.state.response = null; this.nestedResult = null;
      this.clearQueryResult();
      this.applyQueryProfile();
      const saved = this.profileDrafts[value];
      if (value === "flat") {
        if (saved?.state) Object.assign(this.state, saved.state, {response: null});
        this.state.rawDirty = Boolean(saved?.rawDirty);
        this.renderAll();
        if (saved) {
          this.root.querySelector("[data-sac-request]").value = saved.raw;
          this.state.rawDirty = saved.rawDirty;
          const edited = this.root.querySelector("[data-sac-edited]"); if (edited) edited.hidden = !saved.rawDirty;
        }
        this.setImportMessage(`${this.remoteMode ? "Flat Detail" : "Detail"} draft restored.`, "success");
        this.updateCurl(); return;
      }
      if (value === "root") {
        if (saved) {
          this.root.querySelector("[data-sac-request]").value = saved.raw;
          this.state.rawDirty = saved.rawDirty;
          this.updateCurl(); return;
        }
        return this.selectRootMode("root");
      }
      if (value === "aggregate") {
        if (!this.aggregateFeatures) throw new Error("Aggregates are unavailable on this publication.");
        if (!this.aggregateState || fresh) this.aggregateState = this.newAggregateState();
        this.state.rawDirty = Boolean(saved?.rawDirty);
        this.renderAggregateBuilder();
        if (saved?.rawDirty) this.root.querySelector("[data-sac-request]").value = saved.raw;
        else this.syncAggregateRequest();
        const edited = this.root.querySelector("[data-sac-edited]"); if (edited) edited.hidden = !this.state.rawDirty;
        this.setImportMessage("Aggregate queries use the explorer profile of this publication.", "success");
        this.updateCurl(); return;
      }
      if (saved) {
        this.root.querySelector("[data-sac-request]").value = saved.raw;
        this.state.rawDirty = saved.rawDirty;
        this.renderNestedBuilder(); this.updateCurl(); return;
      }
      try {
        const context = await this.freshNestedContext();
        if (sequence !== this.nestedRestoreSequence || this.queryProfile !== "nested") return;
        this.nestedDetailContext = context;
        this.nestedState = {format: "selecto.nested-detail-state", format_version: 1,
          intent: global.SelectoExplorerClient.createNestedDetailIntent(context.features)};
        this.nestedBlocked = false; this.nestedInitialError = null;
        this.syncNestedRequest(); this.renderNestedBuilder();
        this.setImportMessage("New nested draft uses the current authenticated publication.", "success");
      } catch (error) {
        if (sequence !== this.nestedRestoreSequence || this.queryProfile !== "nested") return;
        this.nestedBlocked = true;
        this.setImportMessage(`Nested mode blocked: ${error.message}`, "error", error);
      }
    }

    async restoreNestedState(raw) {
      this.retainProfileDraft();
      this.cancelQuery();
      this.rootRestoreSequence = (this.rootRestoreSequence || 0) + 1;
      const sequence = this.nestedRestoreSequence = (this.nestedRestoreSequence || 0) + 1;
      this.queryProfile = "nested"; this.nestedState = null; this.nestedBlocked = true;
      this.nestedInitialError = null;
      const editor = this.root.querySelector("[data-sac-request]"); editor.value = raw;
      const stateEditor = this.root.querySelector("[data-sac-nested-state]"); if (stateEditor) stateEditor.value = raw;
      this.state.rawDirty = true;
      this.state.response = null; this.nestedResult = null; this.clearQueryResult();
      this.applyQueryProfile();
      try {
        const state = global.SelectoExplorerClient.decodeNestedDetailState(raw);
        const context = await this.freshNestedContext(undefined, state.intent.binding.domain_id);
        if (sequence !== this.nestedRestoreSequence || this.queryProfile !== "nested") return false;
        global.SelectoExplorerClient.assertNestedDetailIntent(state.intent, context, {origin:"state"});
        this.nestedDetailContext = context; this.nestedDomainId = state.intent.binding.domain_id;
        this.nestedState = state; this.nestedBlocked = false; this.blockedInitialRequestText = null; this.nestedInitialError = null;
        while (state.intent.filters.some(filter=>filter.id === `nested-filter-${this.nextNestedFilterId}`)) this.nextNestedFilterId++;
        this.syncNestedRequest(); this.renderNestedBuilder();
        this.setImportMessage("Nested state restored. Selection, filters, page and exact presentation retained; Run is explicit.", "success");
        return true;
      } catch (error) {
        if (sequence !== this.nestedRestoreSequence || this.queryProfile !== "nested") return false;
        this.nestedInitialError = error;
        this.setImportMessage(`Nested state blocked: ${error.message}`, "error", error);
        this.setStatus(error.message, "error", error); return false;
      }
    }

    syncNestedRequest() {
      const payload = this.buildPayload();
      const editor = this.root.querySelector("[data-sac-request]");
      editor.value = JSON.stringify(payload, null, 2); editor.readOnly = false;
      this.nestedStateRequestText = editor.value;
      const stateEditor = this.root.querySelector("[data-sac-nested-state]");
      if (stateEditor) stateEditor.value = JSON.stringify(this.nestedState);
      this.state.rawDirty = false;
      const edited = this.root.querySelector("[data-sac-edited]"); if (edited) edited.hidden = true;
      const run = this.root.querySelector("[data-sac-run]"); if (run) run.disabled = false;
      this.updateCurl();
    }

    nestedChanged(mutator, renderBuilder = true) {
      if (!this.nestedState || this.nestedBlocked) return;
      // Invalid partial builder edits stay visible. Only Run/Save requires a complete intent.
      mutator(this.nestedState.intent);
      this.nestedRestoreSequence = (this.nestedRestoreSequence || 0) + 1;
      this.cancelQuery(); this.nestedResult = null; this.state.response = null;
      this.clearQueryResult();
      const stateEditor = this.root.querySelector("[data-sac-nested-state]");
      if (stateEditor) stateEditor.value = JSON.stringify(this.nestedState);
      try { this.syncNestedRequest(); this.setImportMessage("", ""); }
      catch (error) {
        this.root.querySelector("[data-sac-run]").disabled = true;
        this.setImportMessage(`Nested draft incomplete: ${error.message}`, "error", error);
      }
      if (renderBuilder) this.renderNestedBuilder();
    }

    nestedStateStorageKey() { return `selecto.console.nested-state:${this.base}`; }
    async nestedStateAction(action) {
      const stateEditor = this.root.querySelector("[data-sac-nested-state]");
      try {
        if (action === "restore") return this.restoreNestedState(stateEditor.value);
        if (action === "private") {
          const saved = global.localStorage.getItem(this.nestedStateStorageKey());
          if (!saved) throw nestedError("No private nested state saved.", "invalid-nested-state");
          return this.restoreNestedState(saved);
        }
        if (this.queryProfile !== "nested" || this.nestedBlocked || !this.nestedState) throw nestedError("Restore a complete nested draft first.", "invalid-nested-state");
        const state = global.SelectoExplorerClient.decodeNestedDetailState(stateEditor.value);
        const editor = this.root.querySelector("[data-sac-request]");
        const stateText = stateEditor.value;
        const matches = () => this.queryProfile === "nested" && stateEditor.value === stateText && editor.value === this.nestedStateRequestText && JSON.stringify(state) === JSON.stringify(this.nestedState);
        if (!matches()) throw nestedError("State and query editor differ. Restore the complete intended nested state before saving or sharing.", "invalid-nested-state");
        const context = await this.freshNestedContext();
        if (!matches()) throw new Error("Nested draft changed during discovery.");
        global.SelectoExplorerClient.assertNestedDetailIntent(state.intent, context, {origin:"state"});
        const encoded = global.SelectoExplorerClient.encodeNestedDetailState(state);
        if (action === "save") {
          global.localStorage.setItem(this.nestedStateStorageKey(), JSON.stringify(state));
          // A private action never leaves this payload in a share URL.
          const url = new URL(global.location.href); const slots = new URLSearchParams(url.hash.slice(1));
          slots.delete("nested_request"); url.hash = slots.toString();
          global.history?.replaceState(global.history.state, "", url.href);
          this.setImportMessage("Private nested state saved in this browser.", "success");
        } else {
          const url = new URL(global.location.href); const slots = new URLSearchParams(); slots.set("nested_request", encoded); url.hash = slots.toString();
          await this.copy(url.href, this.root.querySelector("[data-sac-nested-link]"));
          this.setImportMessage("Nested state URL copied.", "success");
        }
      } catch (error) { this.setImportMessage(`Nested state blocked: ${error.message}`, "error", error); }
    }

    renderNestedBuilder() {
      const target = this.root.querySelector("[data-sac-nested-builder]");
      if (!target) return;
      target.replaceChildren();
      const restart = element("button", "sac-text-button", "Start new nested draft"); restart.type = "button";
      restart.dataset.sacNestedNew = ""; target.append(restart);
      if (!this.nestedState || this.nestedBlocked) {
        target.append(element("p", "sac-help", "Nested draft is blocked. Restore valid state or start a new current-publication draft."));
        return;
      }
      const intent = this.nestedState.intent, features = this.nestedDetailContext.features, collection = features.collections[0];
      const roots = new Map(features.root_fields.map(f => [f.id, f])), children = new Map(collection.fields.map(f => [f.id, f]));
      const clock = element("div", ""); this.renderAsOf(clock, "nested"); target.append(clock);
      target.append(element("h2", "", "Complete nested Detail"), element("p", "sac-help", "Choose parent fields and one complete collection. UTC · en-US · exact scalar text."));
      const button = (text, action, index, group) => {
        const node = element("button", "sac-text-button", text); node.type = "button";
        node.dataset.sacNestedAction = action; node.dataset.index = String(index); node.dataset.group = group;
        return node;
      };
      const selector = (label, name, values, selected, index) => {
        const wrapper = element("label", "", label), select = element("select", "");
        select.setAttribute("aria-label", label); select.dataset.sacNestedControl = name;
        if (index !== undefined) select.dataset.index = String(index);
        appendOptions(select, values, selected); wrapper.append(select); return wrapper;
      };
      const choices = [...roots.values()].map(f => ({value:f.id,label:f.label}));
      target.append(selector("Add parent field", "add-root", [{value:"",label:"Choose parent field"}, ...choices.filter(f => !intent.select.includes(f.value))], ""));
      const selected = element("ol", "sac-nested-selected");
      intent.select.forEach((item, i) => {
        const row = element("li", "", Array.isArray(item) ? collection.label : roots.get(item)?.label || item);
        row.append(button("Up", "up", i, "select"), button("Down", "down", i, "select"));
        if (!Array.isArray(item)) row.append(button("Remove", "remove", i, "select"));
        selected.append(row);
      }); target.append(selected);
      const childIds = intent.select.find(Array.isArray);
      target.append(element("h3", "", collection.label), selector("Add child field", "add-child", [{value:"",label:"Choose child field"}, ...collection.fields.filter(f=>!childIds.includes(f.id)).map(f=>({value:f.id,label:f.label}))], ""));
      const childList = element("ol", "sac-nested-selected");
      childIds.forEach((id,i) => {const row=element("li","",children.get(id)?.label || id); row.append(button("Up","up",i,"children"),button("Down","down",i,"children"),button("Remove","remove",i,"children"));childList.append(row);}); target.append(childList);
      target.append(element("h3", "", "Parent filters (AND)"), button("Add filter", "add-filter", 0, "filters"));
      intent.filters.forEach((filter,i) => {
        const field = roots.get(filter.field), row = element("div", "sac-nested-filter");
        row.dataset.filterId = filter.id; row.dataset.filterProfile = "nested";
        row.append(selector("Filter field", "filter-field", choices, filter.field, i), selector("Operator", "filter-op", this.queryFilterOperators(field, "nested").map(op=>({value:op,label:optionLabel(op)})), filter.op, i));
        if (!["is_null","is_not_null"].includes(filter.op)) {
          if (filter.op === "on") row.append(this.periodControl(filter, field));
          else if (field.type === "boolean") row.append(selector("Filter value", "filter-value", [{value:"true",label:"true"},{value:"false",label:"false"}], String(filter.value), i));
          else {const label=element("label","","Exact filter value"),input=element("input","");input.type="text";input.value=filter.value;input.dataset.sacNestedControl="filter-value";input.dataset.index=String(i);input.setAttribute("aria-label","Exact filter value");label.append(input);row.append(label);}
        }
        row.append(button("Remove", "remove", i, "filters")); target.append(row);
      });
      target.append(element("h3", "", "Parent ordering"), button("Add sort", "add-order", 0, "orders"));
      intent.order_by.forEach((order,i)=>{const row=element("div","sac-nested-filter");row.append(selector("Sort field","order-field",choices,order.field,i),selector("Direction","order-direction",[{value:"asc",label:"Ascending"},{value:"desc",label:"Descending"}],order.direction,i),button("Remove","remove",i,"orders"));target.append(row);});
      const paging=element("div","sac-inline-controls");
      for (const [name,min,max] of [["limit",1,25],["offset",0,100000]]) {const label=element("label","",name === "limit" ? "Parent limit" : "Parent offset"),input=element("input","");input.type="number";input.min=String(min);input.max=String(max);input.value=String(intent[name]);input.dataset.sacNestedControl=name;input.setAttribute("aria-label",name === "limit" ? "Parent limit" : "Parent offset");label.append(input);paging.append(label);}
      paging.append(selector("Row shape","row-format",[{value:"arrays",label:"Ordered arrays"},{value:"objects",label:"JSON objects"}],intent.row_format));
      paging.append(button("Previous page","previous",0,"page"),button("Next page","next",0,"page"));target.append(paging);
    }

    nestedControl(target) {
      const name = target.dataset.sacNestedControl, index = Number(target.dataset.index);
      this.nestedChanged(intent => {
        const roots = new Map(this.nestedDetailContext.features.root_fields.map(f=>[f.id,f]));
        if (name === "add-root" && target.value) intent.select.push(target.value);
        if (name === "add-child" && target.value) intent.select.find(Array.isArray).push(target.value);
        if (name === "filter-field") {const f=intent.filters[index];this.periodPrecisions.delete(f);f.field=target.value;f.op="eq";f.value=roots.get(f.field).type === "boolean" ? false : "";}
        if (name === "filter-op") {const f=intent.filters[index];this.periodPrecisions.delete(f);f.op=target.value;if(["is_null","is_not_null"].includes(f.op))delete f.value;else if(!Object.hasOwn(f,"value"))f.value=roots.get(f.field).type === "boolean" ? false : "";}
        if (name === "filter-value") {const f=intent.filters[index];f.value=roots.get(f.field).type === "boolean" ? target.value === "true" : target.value;}
        if (name === "order-field") intent.order_by[index].field=target.value;
        if (name === "order-direction") intent.order_by[index].direction=target.value;
        if (["limit","offset"].includes(name)) intent[name]=/^(?:0|[1-9]\d*)$/.test(target.value) ? Number(target.value) : NaN;
        if (name === "row-format") intent.row_format=target.value;
      // Committing a text/number input on blur must not replace the button
      // receiving the same pointer gesture before its click can be dispatched.
      }, target.tagName !== "INPUT");
    }

    nestedAction(target) {
      const action=target.dataset.sacNestedAction,index=Number(target.dataset.index),group=target.dataset.group;
      if (group === "page" && (this.queryProfile !== "nested" || this.nestedBlocked || !this.nestedState)) {this.setImportMessage("Restore a complete nested draft before using builder paging.","error");return;}
      if (group === "page" && this.state.rawDirty) {this.setImportMessage("Reset the manual JSON to the complete nested draft before using builder paging.","error");return;}
      if (group === "page" && action === "next" && (this.nestedResult?.metadata.canonical.hasMore !== true || this.nestedState.intent.offset + this.nestedState.intent.limit > 100000)) {this.setImportMessage("Run the current page before advancing to available rows within the page bound.","error");return;}
      if (group === "page" && action === "previous" && this.nestedState.intent.offset === 0) return;
      this.nestedChanged(intent=>{
        const items=group === "children" ? intent.select.find(Array.isArray) : group === "select" ? intent.select : group === "filters" ? intent.filters : intent.order_by;
        if (action === "remove") items.splice(index,1);
        if (action === "up" && index>0) [items[index-1],items[index]]=[items[index],items[index-1]];
        if (action === "down" && index<items.length-1) [items[index+1],items[index]]=[items[index],items[index+1]];
        if (action === "add-filter" && intent.filters.length<20) {const f=this.nestedDetailContext.features.root_fields[0];while(intent.filters.some(filter=>filter.id===`nested-filter-${this.nextNestedFilterId}`))this.nextNestedFilterId++;intent.filters.push({id:`nested-filter-${this.nextNestedFilterId++}`,field:f.id,op:"eq",value:f.type==="boolean" ? false : ""});}
        if (action === "add-order" && intent.order_by.length<10) {const f=this.nestedDetailContext.features.root_fields.find(f=>!intent.order_by.some(o=>o.field===f.id));if(f)intent.order_by.push({field:f.id,direction:"asc"});}
        if (group === "page") intent.offset=action === "previous" ? Math.max(0,intent.offset-intent.limit) : intent.offset+intent.limit;
      });
      if (group === "page") return this.run();
    }

    async freshRootContext(signal) {
      if (!this.explorerClient || !this.explorerMetadata) throw new Error("Recursive root predicates unavailable on this publication.");
      const context = await this.explorerClient.getRootPredicateContext(this.explorerMetadata.domain.id,{signal});
      this.rootPredicateContext = context;
      return context;
    }

    async restoreRootState(raw) {
      this.queryProfile = "root";
      this.nestedRestoreSequence = (this.nestedRestoreSequence || 0) + 1;
      const nestedBuilder = this.root.querySelector("[data-sac-nested-builder]"); if (nestedBuilder) nestedBuilder.hidden = true;
      const sequence = this.rootRestoreSequence = (this.rootRestoreSequence || 0) + 1;
      const stateEditor = this.root.querySelector("[data-sac-root-state]");
      if (stateEditor) stateEditor.value = raw;
      const editor = this.root.querySelector("[data-sac-request]");
      // Retain the input before asynchronous discovery or refusal.
      editor.value = raw;
      this.state.rawDirty = true;
      this.rootState = null;
      this.rootMode = true;
      this.rootStateRequestText = null;
      try {
        const state = global.SelectoExplorerClient.parseRootPredicateState(raw);
        const context = await this.freshRootContext();
        if (sequence !== this.rootRestoreSequence) return false;
        global.SelectoExplorerClient.assertRootPredicateIntent(state.intent,context);
        this.blockedInitialRequestText = null;
        this.rootState = state; this.rootMode = true;
        this.renderQuerySections();
        const selector = this.root.querySelector("[data-sac-root-mode]"); if (selector) selector.value = "root";
        editor.value = JSON.stringify(this.buildPayload(),null,2);
        this.rootStateRequestText = editor.value;
        this.root.querySelector("[data-sac-edited]").hidden = false;
        this.setImportMessage("Bound root state restored. Tree and presentation retained.","success");
        this.updateCurl(); return true;
      } catch (error) {
        if (sequence !== this.rootRestoreSequence) return false;
        this.setImportMessage(`Root state blocked: ${error.message}`,"error");
        this.setStatus(error.message,"error"); return false;
      }
    }

    async selectRootMode(value) {
      if (value === "flat") {
        this.queryProfile = "flat";
        this.rootRestoreSequence = (this.rootRestoreSequence || 0) + 1;
        this.blockedInitialRequestText = null;
        const builder = this.root.querySelector(".sac-builder"); if (builder) builder.hidden = false;
        this.rootMode = false; this.rootState = null; this.rootStateRequestText = null;
        this.state.rawDirty = false; this.syncRequest(true); return;
      }
      const sequence = this.rootRestoreSequence = (this.rootRestoreSequence || 0) + 1;
      try {
        const context = await this.freshRootContext();
        if (sequence !== this.rootRestoreSequence) return;
        const intent = {format:"selecto.root-predicate-ui-intent",format_version:1,mode:"recursive",binding:{...context.binding},select:context.features.default_select.slice(),predicate:{kind:"absent"},order_by:[],limit:100,offset:0,presentation:{timezone:this.state.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,locale:navigator.language || "en-US"}};
        await this.restoreRootState(JSON.stringify({format:"selecto.root-predicate-state",format_version:1,intent}));
      } catch (error) {this.setImportMessage(error.message,"error");}
    }

    rootStateStorageKey() {return `selecto.console.root-state:${this.base}`;}
    async rootStateAction(action) {
      const stateEditor = this.root.querySelector("[data-sac-root-state]");
      try {
        if (action === "restore") return this.restoreRootState(stateEditor.value);
        if (action === "private") {
          const saved = global.localStorage.getItem(this.rootStateStorageKey());
          if (!saved) throw new Error("No private root state saved.");
          return this.restoreRootState(saved);
        }
        // Save only a complete bound state. Never infer a binding from raw text.
        const state = global.SelectoExplorerClient.parseRootPredicateState(stateEditor.value);
        const queryEditor = this.root.querySelector("[data-sac-request]");
        const editorsMatch = () => this.rootState && queryEditor.value === this.rootStateRequestText && JSON.stringify(state) === JSON.stringify(this.rootState);
        if (!editorsMatch()) throw new Error("State and query editor differ. Restore the complete intended root state before saving or sharing.");
        const context = await this.freshRootContext();
        if (!editorsMatch()) throw new Error("State and query editor differ. Restore the complete intended root state before saving or sharing.");
        global.SelectoExplorerClient.assertRootPredicateIntent(state.intent,context);
        const encoded = global.SelectoExplorerClient.encodeRootPredicateState(state);
        if (action === "save") {
          global.localStorage.setItem(this.rootStateStorageKey(),JSON.stringify(state));
          this.setImportMessage("Private root state saved in this browser.","success");
        } else {
          const url = new URL(global.location.href); url.hash = `request=${encoded}`;
          await this.copy(url.href,this.root.querySelector("[data-sac-root-link]"));
          this.setImportMessage("Root state URL copied.","success");
        }
      } catch (error) {this.setImportMessage(`Root state blocked: ${error.message}`,"error");}
    }

    async copyRequestLink(source) {
      try {
        const editor = this.root.querySelector("[data-sac-request]");
        const payload = global.SelectoCanonicalClient.parseStrictJSON(editor.value, {maxBytes:65536});
        if (!["flat", "nested", "aggregate"].includes(this.queryProfile)) return;
        const url = new URL(global.location.href);
        const slots = new URLSearchParams();
        slots.set("request", JSON.stringify(payload)); slots.set("profile", this.queryProfile);
        url.hash = slots.toString();
        await this.copy(url.href, source);
      } catch (error) { this.setImportMessage(`Cannot copy request link: ${error.message}`, "error"); }
    }

    loadRequestIntoChooser() {
      const editor = this.root.querySelector("[data-sac-request]");
      let payload;
      try {
        payload = this.remoteMode ? global.SelectoCanonicalClient.parseStrictJSON(editor.value) : JSON.parse(editor.value);
        if (payload.format === "selecto.root-predicate-state") return this.restoreRootState(editor.value);
        if (payload.format === "selecto.remote-query" && payload.format_version === 2) throw new Error("Recursive v2 stays in the raw editor; this chooser is unavailable for the complete tree.");
        this.loadPayloadIntoChooser(payload);
      } catch (error) {
        this.setImportMessage(`The chooser cannot represent this JSON: ${error.message} You can still run it, but the chooser will not track it; you are in manual JSON mode.`, "error");
        return false;
      }
      if (this.queryProfile === "nested") {this.applyQueryProfile(); this.syncNestedRequest();}
      else if (this.queryProfile === "aggregate") {this.applyQueryProfile(); this.renderAggregateBuilder(); this.syncAggregateRequest();}
      else this.renderAll();
      this.setImportMessage("Chooser updated from the request JSON.", "success");
      return true;
    }

    syncRequest(force) {
      this.renderDomainPin();
      if (this.queryProfile === "aggregate") {
        if (!this.state.rawDirty || force) this.syncAggregateRequest();
        return;
      }
      if (this.queryProfile === "nested") {
        if (this.state.rawDirty && !force) return;
        try { this.syncNestedRequest(); }
        catch (error) { this.setImportMessage(error.message, "error"); }
        return;
      }
      if (this.state.queryMethod === "get" && this.resourcePath) {
        const model = this.buildResourceRequest();
        const editor = this.root.querySelector("[data-sac-request]");
        editor.value = model.path || this.resourcePath;
        editor.readOnly = true;
        this.root.querySelector("[data-sac-query-path]").textContent = model.path || this.resourcePath;
        this.root.querySelector("[data-sac-run]").disabled = Boolean(model.errors.length);
        this.state.rawDirty = false;
        this.root.querySelector("[data-sac-edited]").hidden = true;
        this.setImportMessage(model.errors.join(" "), model.errors.length ? "error" : "");
        this.updateCurl();
        return;
      }
      this.root.querySelector("[data-sac-request]").readOnly = false;
      this.root.querySelector("[data-sac-query-path]").textContent = this.queryPath;
      this.root.querySelector("[data-sac-run]").disabled = false;
      if (this.state.rawDirty && !force) return;
      try {
        this.root.querySelector("[data-sac-request]").value = JSON.stringify(this.buildPayload(), null, 2);
      } catch (error) {
        this.root.querySelector("[data-sac-run]").disabled = true;
        this.setImportMessage(error.message, "error");
        return;
      }
      this.state.rawDirty = false;
      this.root.querySelector("[data-sac-edited]").hidden = true;
      if (force) this.setImportMessage("", "");
      this.updateCurl();
    }

    renderResponseFileOptions() {
      const format = this.responseFormat(this.state.responseFormat);
      const wrapper = this.root.querySelector("[data-sac-response-filename-wrap]");
      const input = this.root.querySelector("[data-sac-response-filename]");
      const help = this.root.querySelector("[data-sac-response-filename-help]");
      const downloadable = format.id !== "json";
      wrapper.hidden = !downloadable;
      input.required = downloadable;
      input.value = this.state.responseFilename;
      input.placeholder = `query.${format.extension}`;
      const validation = validateDownloadFilename(this.state.responseFilename, format);
      input.setCustomValidity(validation.error);
      help.textContent = downloadable
        ? `Required. Use a safe filename ending in .${format.extension}.`
        : "";
    }

    updateCurl() {
      if (this.queryProfile === "aggregate") {
        const editor = this.root.querySelector("[data-sac-request]");
        const target = this.root.querySelector("[data-sac-curl]");
        if (target) target.textContent = this.curlCommand(this.aggregateQueryPath, editor ? editor.value : "");
        return;
      }
      if (this.queryProfile !== "nested" && this.state.queryMethod === "get" && this.resourcePath) {
        const model = this.buildResourceRequest();
        const target = this.root.querySelector("[data-sac-curl]");
        if (target) target.textContent = model.path
          ? this.getCurlCommand(model.path) : model.errors.join(" ");
        return;
      }
      const editor = this.root.querySelector("[data-sac-request]");
      const body = editor ? editor.value : JSON.stringify(this.buildPayload(), null, 2);
      const command = this.curlCommand(
        this.queryPath, body, this.state.responseFormat, this.state.responseFilename,
        this.queryProfile === "nested" && this.nestedDetailContext && !this.nestedBlocked
          ? {"Selecto-Nested-Detail-Context": global.SelectoCanonicalClient.encodeNestedDetailContext(global.SelectoCanonicalClient.nestedDetailContext(this.nestedDetailContext.features))} : {},
      );
      const target = this.root.querySelector("[data-sac-curl]");
      if (target) target.textContent = command;
    }

    responseFormat(formatId) {
      return this.queryResponseFormats.find((format) => format.id === formatId)
        || QUERY_RESPONSE_FORMATS.find((format) => format.id === formatId)
        || QUERY_RESPONSE_FORMATS[0];
    }

    curlCommand(path, body, responseFormat = "json", responseFilename = "", extraHeaders = {}) {
      const auth = curlAuthConfiguration(this.curlAuth);
      const format = this.responseFormat(responseFormat);
      const validation = validateDownloadFilename(responseFilename, format);
      const filename = format.id === "json"
        ? "" : validation.error ? `query.${format.extension}` : validation.value;
      const requestPath = filename ? pathWithDownloadFilename(path, filename) : path;
      const origin = this.origin || window.location.origin;
      const url = `${origin}${requestPath}`;
      const command = [
        `curl -X POST ${shellEscape(url)}`,
        ...auth.args,
        "  -H 'Content-Type: application/json'",
        `  -H ${shellEscape(`Accept: ${format.mediaType}`)}`,
        ...Object.entries(extraHeaders).filter(([_name, value]) => String(value || "").trim())
          .map(([name, value]) => `  -H ${shellEscape(`${name}: ${value}`)}`),
        `  --data-binary ${shellEscape(body)}`,
      ];
      if (format.id !== "json") command.push(`  --output ${shellEscape(filename)}`);
      return command.join(" \\\n");
    }

    getCurlCommand(path) {
      const auth = curlAuthConfiguration(this.curlAuth);
      const origin = this.origin || window.location.origin;
      const url = `${origin}${path}`;
      return [
        `curl -X GET ${shellEscape(url)}`,
        ...auth.args,
        "  -H 'Accept: application/json'",
      ].join(" \\\n");
    }

    mutationHeaders(kind) {
      const headers = kind === "write" ? Object.assign({}, this.writeState.headers || {}) : {};
      if (kind === "write" && this.writeState.rowRevisionMode === "if-match"
          && ["update", "delete"].includes(this.writeState.operation)) {
        const tag = formatIfMatchHeader(this.writeState.rowRevision);
        if (tag) headers["If-Match"] = tag;
      }
      if (kind === "action" && this.actionState.rowRevisionMode === "if-match") {
        const tag = formatIfMatchHeader(this.actionState.rowRevision);
        if (tag) headers["If-Match"] = tag;
      }
      return headers;
    }

    updateMutationCurl(kind, path) {
      const editor = this.root.querySelector(`[data-sac-${kind}-request]`);
      const target = this.root.querySelector(`[data-sac-${kind}-curl]`);
      const headers = this.mutationHeaders(kind);
      if (editor && target) target.textContent = this.curlCommand(
        path, editor.value, "json", "", headers,
      );
    }

    coerceValue(raw, type, label) {
      const text = String(raw === undefined ? "" : raw).trim();
      if (type === "date") {
        const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
        const valid = match && (() => {
          const value = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
          return value.getUTCFullYear() === Number(match[1])
            && value.getUTCMonth() + 1 === Number(match[2])
            && value.getUTCDate() === Number(match[3]);
        })();
        return valid ? {value: text} : {
          value: raw, error: `${label} must be an ISO date (YYYY-MM-DD); uncheck it to omit it.`,
        };
      }
      if (type === "boolean") {
        if (text === "true") return {value: true};
        if (text === "false") return {value: false};
        return {value: raw, error: `${label} must be true or false.`};
      }
      if (type === "integer") {
        if (/^-?\d+$/.test(text)) return {value: Number.parseInt(text, 10)};
        return {value: raw, error: `${label} must be an integer.`};
      }
      if (["float", "number"].includes(type)) {
        const value = Number(text);
        if (text !== "" && Number.isFinite(value)) return {value};
        return {value: raw, error: `${label} must be a number.`};
      }
      // Decimal values remain strings so API clients do not lose precision.
      if (type === "decimal" && text !== "" && !/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) {
        return {value: raw, error: `${label} must be a decimal number.`};
      }
      if (type === "epoch_datetime") {
        if (/^-?\d+$/.test(text)) return {value: Number.parseInt(text, 10)};
        return {value: raw, error: `${label} must be epoch seconds.`};
      }
      if (["json", "object", "array"].includes(type)) {
        try {
          const value = JSON.parse(text);
          if (type === "array" && !Array.isArray(value)) throw new Error("array");
          if (type === "object" && (!value || Array.isArray(value) || typeof value !== "object")) throw new Error("object");
          return {value};
        } catch (_error) {
          return {value: raw, error: `${label} must be valid JSON${type === "json" ? "" : ` for an ${type}`}.`};
        }
      }
      return {value: String(raw === undefined ? "" : raw)};
    }

    formValueFor(value, type, label, column) {
      if (value === null || value === undefined) {
        throw new Error(`${label} cannot be represented by this form because it is null.`);
      }
      const normalizedType = String(type || "string").toLowerCase();
      const choices = Array.isArray(column && column.options)
        ? column.options : Array.isArray(column && column.enum) ? column.enum : null;
      if (choices && !choices.some((choice) => String(choice && typeof choice === "object" ? choice.value : choice) === String(value))) {
        throw new Error(`${label} is not an available choice.`);
      }
      if (["json", "object", "array"].includes(normalizedType)) {
        if (normalizedType === "array" && !Array.isArray(value)) throw new Error(`${label} must be an array.`);
        if (normalizedType === "object" && (!isPlainObject(value))) throw new Error(`${label} must be an object.`);
        return JSON.stringify(value);
      }
      if (normalizedType === "boolean") {
        if (value !== true && value !== false && value !== "true" && value !== "false") throw new Error(`${label} must be true or false.`);
        return String(value);
      }
      if (["integer", "epoch_datetime"].includes(normalizedType)) {
        const raw = String(value);
        if (!/^-?\d+$/.test(raw)) throw new Error(`${label} must be an integer.`);
        return raw;
      }
      if (["float", "number", "decimal"].includes(normalizedType)) {
        const raw = String(value);
        const converted = this.coerceValue(raw, normalizedType, label);
        if (converted.error) throw new Error(converted.error);
        return raw;
      }
      if (typeof value !== "string") throw new Error(`${label} must be a string.`);
      const converted = this.coerceValue(value, normalizedType, label);
      if (converted.error) throw new Error(converted.error);
      return value;
    }

    writeAssignmentState(assignments, fields, rules, permission, label) {
      if (!isPlainObject(assignments)) throw new Error(`${label} assignments must be a JSON object.`);
      const rawAssignments = {};
      const included = {};
      Object.entries(assignments).forEach(([name, value]) => {
        const field = fields.get(name);
        const rule = rules && rules[name];
        if (!field || !rule || !rule[permission]) throw new Error(`${label} field ${name} is not writable for this operation.`);
        rawAssignments[name] = this.formValueFor(value, field.type, `${label} ${field.label || name}`, field.column);
        included[name] = true;
      });
      return {assignments: rawAssignments, included};
    }

    writeStateFromPayload(payload) {
      if (!isPlainObject(payload)) throw new Error("The write request must be a JSON object.");
      if (typeof payload.operation !== "string" || !this.writeOperations().includes(payload.operation)) {
        throw new Error("Choose an enabled write operation.");
      }
      const extensionSpecs = this.writeExtensions(payload.operation);
      const unknown = onlyKeys(payload, [
        ...GOVERNED_WRITE_PROPERTIES, ...extensionSpecs.map((spec) => spec.name),
      ]);
      if (unknown.length) throw new Error(`Unsupported write properties: ${unknown.join(", ")}.`);
      const extensions = {};
      extensionSpecs.forEach((spec) => {
        if (payload[spec.name] === undefined) return;
        if (spec.boolean && typeof payload[spec.name] !== "boolean") throw new Error(`${spec.name} must be true or false.`);
        extensions[spec.name] = {
          included: true,
          text: spec.boolean ? String(payload[spec.name]) : JSON.stringify(payload[spec.name], null, 2),
        };
      });

      const operation = payload.operation;
      const fields = new Map(this.rootFields().map((field) => [field.name, field]));
      const contract = this.writeContract();
      const permission = ["insert", "upsert"].includes(operation) ? "insertable" : "updatable";
      let assignmentState = {assignments: {}, included: {}};
      if (operation !== "delete") {
        assignmentState = this.writeAssignmentState(
          payload.assignments === undefined ? {} : payload.assignments,
          fields, contract.fields || {}, permission, "Root",
        );
      } else if (Object.prototype.hasOwnProperty.call(payload, "assignments")) {
        throw new Error("Delete JSON cannot include assignments because the delete form cannot represent them.");
      }

      if (payload.retry_key !== undefined && typeof payload.retry_key !== "string") {
        throw new Error("retry_key must be a string.");
      }
      if (payload.row_revision !== undefined) {
        if (typeof payload.row_revision !== "string") throw new Error("row_revision must be a string.");
        if (!["update", "delete"].includes(operation)) throw new Error("row_revision only applies to update or delete.");
      }

      const draft = {
        operation,
        assignments: assignmentState.assignments,
        included: assignmentState.included,
        filters: [],
        expectedCount: payload.expected_count === undefined ? 1 : payload.expected_count,
        returning: [],
        conflictTarget: [],
        updateFields: [],
        relationships: {},
        headers: Object.assign({}, this.writeState.headers || {}),
        extensions,
        retryKey: payload.retry_key || "",
        rowRevision: payload.row_revision || "",
        rowRevisionMode: "body",
        rawDirty: false,
        response: null,
      };

      if (payload.filters !== undefined) {
        if (!["update", "delete"].includes(operation)) throw new Error(`${humanize(operation)} does not use target filters in this form.`);
        if (!Array.isArray(payload.filters)) throw new Error("filters must be an array.");
        draft.filters = payload.filters.map((filter, index) => {
          if (!isPlainObject(filter)) throw new Error(`Filter ${index + 1} must be a JSON object.`);
          const extra = onlyKeys(filter, ["field", "op", "value"]);
          if (extra.length) throw new Error(`Filter ${index + 1} has unsupported properties: ${extra.join(", ")}.`);
          const field = fields.get(filter.field);
          if (!field) throw new Error(`Filter ${index + 1} must use a public root field.`);
          if (typeof filter.op !== "string" || !/^(eq|ne|gt|gte|lt|lte|in|is_null|not_null)$/.test(filter.op)) {
            throw new Error(`Filter ${index + 1} has an unsupported operator.`);
          }
          const nullOperator = /^(is_null|not_null)$/.test(filter.op);
          if (nullOperator && Object.prototype.hasOwnProperty.call(filter, "value")) throw new Error(`Filter ${index + 1} cannot include a value for ${filter.op}.`);
          if (!nullOperator && !Object.prototype.hasOwnProperty.call(filter, "value")) throw new Error(`Filter ${index + 1} requires a value.`);
          let value = "";
          if (filter.op === "in") {
            if (!Array.isArray(filter.value) || !filter.value.length) throw new Error(`Filter ${index + 1} requires a non-empty value array.`);
            value = filter.value.map((item) => {
              const raw = this.formValueFor(item, field.type, `Filter ${index + 1}`, field.column);
              if (raw.includes(",")) throw new Error(`Filter ${index + 1} contains a value with a comma that this form cannot represent.`);
              return raw;
            }).join(", ");
          } else if (!nullOperator) value = this.formValueFor(filter.value, field.type, `Filter ${index + 1}`, field.column);
          return {field: filter.field, op: filter.op, value};
        });
      } else if (["update", "delete"].includes(operation)) {
        draft.filters = [];
      }

      const arrayField = (name, destination) => {
        if (payload[name] === undefined) return;
        if (!Array.isArray(payload[name]) || payload[name].some((field) => typeof field !== "string" || !fields.has(field))) {
          throw new Error(`${name} must contain only public root field names.`);
        }
        if (new Set(payload[name]).size !== payload[name].length) throw new Error(`${name} cannot repeat a field.`);
        draft[destination] = payload[name].slice();
      };
      arrayField("returning", "returning");
      if (operation === "upsert") {
        arrayField("conflict_target", "conflictTarget");
        arrayField("upsert_update_fields", "updateFields");
      } else if (payload.conflict_target !== undefined || payload.upsert_update_fields !== undefined) {
        throw new Error("Conflict fields can only be represented for an upsert.");
      }

      if (payload.relationships !== undefined) {
        if (!["insert", "update"].includes(operation)) throw new Error(`${humanize(operation)} cannot include related writes in this form.`);
        if (!isPlainObject(payload.relationships)) throw new Error("relationships must be a JSON object.");
        const relationships = new Map(this.writeRelationships());
        Object.entries(payload.relationships).forEach(([name, related]) => {
          const spec = relationships.get(name);
          if (!spec) throw new Error(`${name} is not an available writable relationship.`);
          if (!isPlainObject(related)) throw new Error(`${humanize(name)} must be a JSON object.`);
          const extra = onlyKeys(related, ["operation", "assignments", "returning"]);
          if (extra.length) throw new Error(`${humanize(name)} has unsupported properties: ${extra.join(", ")}.`);
          const nestedOperation = related.operation;
          if (!this.relationshipWriteOperations(spec, operation).includes(nestedOperation)) throw new Error(`${humanize(name)} does not allow ${nestedOperation} with a root ${operation}.`);
          if (nestedOperation === "delete") {
            if (Object.hasOwn(related, "assignments") || Object.hasOwn(related, "returning")) throw new Error(`${humanize(name)} delete accepts only an operation.`);
            draft.relationships[name] = {enabled: true, operation: "delete", assignments: {}, included: {}, returning: []};
            return;
          }
          const nestedWrites = spec.domain.writes || {};
          const nestedFields = new Map(this.relationshipFields(spec).map((field) => [field.name, field]));
          const nested = this.writeAssignmentState(
            related.assignments === undefined ? {} : related.assignments,
            nestedFields, nestedWrites.fields || {},
            nestedOperation === "insert" ? "insertable" : "updatable", humanize(name),
          );
          const state = {
            enabled: true, operation: nestedOperation,
            assignments: nested.assignments, included: nested.included, returning: [],
          };
          if (related.returning !== undefined) {
            if (!Array.isArray(related.returning) || related.returning.some((field) => typeof field !== "string" || !nestedFields.has(field))) {
              throw new Error(`${humanize(name)} returning must contain only public related field names.`);
            }
            if (new Set(related.returning).size !== related.returning.length) throw new Error(`${humanize(name)} returning cannot repeat a field.`);
            state.returning = related.returning.slice();
          }
          draft.relationships[name] = state;
        });
      }

      // Import is intentionally structural. Incomplete requests belong in the
      // form so its correctness panel can guide the next edit; only JSON that
      // cannot be represented by these controls is rejected here.
      return draft;
    }

    loadWritePayloadIntoForm(payload) {
      this.writeState = this.writeStateFromPayload(payload);
      return this.writeState;
    }

    buildWriteRequest() {
      const errors = [];
      const operation = this.writeState.operation;
      const operations = this.writeOperations();
      const payload = {operation};
      if (!operations.includes(operation)) errors.push("Choose an enabled write operation.");
      const fields = new Map(this.rootFields().map((field) => [field.name, field]));
      const contract = this.writeContract();
      this.writeHeaderSpecs().forEach((spec) => {
        if (spec.required && !String(this.writeState.headers[spec.name] || "").trim()) {
          errors.push(`${spec.name} request header is required.`);
        }
      });
      const permission = ["insert", "upsert"].includes(operation) ? "insertable" : "updatable";
      if (operation !== "delete") {
        payload.assignments = {};
        // Fields an included host property is given instead of (origin for
        // orig_id): not required, and left out while blank.
        const replacedBy = new Map();
        this.writeExtensions(operation).forEach((spec) => {
          const state = (this.writeState.extensions || {})[spec.name];
          if (state && state.included) spec.replaces.forEach((name) => replacedBy.set(name, spec.name));
        });
        const alternatives = this.writeAlternatives(operation);
        this.rootFields().forEach((field) => {
          const rule = contract.fields && contract.fields[field.name];
          if (replacedBy.has(field.name)) return;
          if (writeFieldRequired(rule, operation) && writeRequiredValueMissing(
            this.writeState.included[field.name], this.writeState.assignments[field.name],
          )) {
            const names = [field.name].concat((alternatives.get(field.name) || []).map((spec) => spec.name));
            errors.push(names.length > 1
              ? `${field.label} (${field.name}) is required for ${operation}: give one of ${names.join(", ")}.`
              : `${field.label} (${field.name}) is required for ${operation}.`);
          }
        });
        Object.keys(this.writeState.included).filter((name) => this.writeState.included[name]).forEach((name) => {
          const field = fields.get(name);
          const rule = contract.fields && contract.fields[name];
          if (replacedBy.has(name)) {
            if (!writeRequiredValueMissing(true, this.writeState.assignments[name])) {
              errors.push(`Give ${name} or ${replacedBy.get(name)}, not both.`);
            }
            return;
          }
          if (!field || !rule || !rule[permission]) {
            errors.push(`${name} is not writable for ${operation}.`);
            return;
          }
          const converted = this.coerceValue(this.writeState.assignments[name], field.type, field.label);
          payload.assignments[name] = converted.value;
          if (converted.error) errors.push(converted.error);
        });
        if (operation !== "update" && !Object.keys(payload.assignments).length) errors.push("Choose at least one assignment.");
      }

      if (["update", "delete"].includes(operation)) {
        payload.filters = this.writeState.filters.map((filter, index) => {
          const field = fields.get(filter.field);
          const item = {field: filter.field, op: filter.op};
          if (!field) errors.push(`Filter ${index + 1} must use a public root field.`);
          if (!/^(eq|ne|gt|gte|lt|lte|in|is_null|not_null)$/.test(filter.op)) errors.push(`Filter ${index + 1} has an unsupported operator.`);
          if (!/^(is_null|not_null)$/.test(filter.op)) {
            if (filter.op === "in") {
              const values = String(filter.value || "").split(",").map((value) => value.trim()).filter(Boolean);
              if (!values.length) errors.push(`Filter ${index + 1} requires one or more values.`);
              item.value = values.map((value) => {
                const converted = this.coerceValue(value, field && field.type || "string", `Filter ${index + 1}`);
                if (converted.error) errors.push(converted.error);
                return converted.value;
              });
            } else {
              if (String(filter.value || "").trim() === "") errors.push(`Filter ${index + 1} requires a value.`);
              const converted = this.coerceValue(filter.value, field && field.type || "string", `Filter ${index + 1}`);
              item.value = converted.value;
              if (converted.error) errors.push(converted.error);
            }
          }
          return item;
        });
        if (!payload.filters.length) errors.push(`${humanize(operation)} requires at least one explicit filter.`);
      }

      const count = Number(this.writeState.expectedCount);
      const operationSpec = contract.operations && contract.operations[operation] || {};
      if (!Number.isInteger(count) || count < 1 || count > 1000) errors.push("Expected affected rows must be an integer from 1 to 1000.");
      else {
        payload.expected_count = count;
        if (count > 1 && !operationSpec.bulk) errors.push("This operation does not permit bulk changes.");
        if (["insert", "upsert"].includes(operation) && count !== 1) errors.push("Insert and upsert must expect exactly one row.");
      }
      if (this.writeState.returning.length) payload.returning = this.writeState.returning.slice();
      if (operation === "upsert") {
        payload.conflict_target = this.writeState.conflictTarget.slice();
        payload.upsert_update_fields = this.writeState.updateFields.slice();
        if (!payload.conflict_target.length) errors.push("Choose at least one conflict target field.");
        if (!payload.upsert_update_fields.length) errors.push("Choose at least one field to update on conflict.");
      }
      const related = {};
      this.writeRelationships().forEach(([name, spec]) => {
        const state = this.writeState.relationships[name];
        if (!state || !state.enabled) return;
        const nestedWrites = spec.domain.writes || {};
        const nestedOperation = state.operation;
        if (!this.relationshipWriteOperations(spec, operation).includes(nestedOperation)) {
          errors.push(`${humanize(name)} does not allow ${nestedOperation} with a root ${operation}.`);
          return;
        }
        if (nestedOperation === "delete") {
          related[name] = {operation: "delete"};
          return;
        }
        const permission = nestedOperation === "insert" ? "insertable" : "updatable";
        const nestedFields = new Map(this.relationshipFields(spec).map((field) => [field.name, field]));
        const assignments = {};
        nestedFields.forEach((field, fieldName) => {
          const rule = nestedWrites.fields && nestedWrites.fields[fieldName];
          if (writeFieldRequired(rule, nestedOperation) && writeRequiredValueMissing(
            state.included[fieldName], state.assignments[fieldName],
          )) {
            errors.push(`${humanize(name)}: ${field.label} (${fieldName}) is required for ${nestedOperation}.`);
          }
        });
        Object.keys(state.included).filter((field) => state.included[field]).forEach((fieldName) => {
          const field = nestedFields.get(fieldName);
          const rule = nestedWrites.fields && nestedWrites.fields[fieldName];
          if (!field || !rule || !rule[permission]) {
            errors.push(`${humanize(name)}: ${fieldName} is not writable for ${nestedOperation}.`);
            return;
          }
          const converted = this.coerceValue(
            state.assignments[fieldName], field.type, `${humanize(name)}: ${field.label}`,
          );
          assignments[fieldName] = converted.value;
          if (converted.error) errors.push(converted.error);
        });
        if (!Object.keys(assignments).length) {
          errors.push(`${humanize(name)} requires at least one assignment.`);
        }
        related[name] = {operation: nestedOperation, assignments};
        if (state.returning && state.returning.length) related[name].returning = state.returning.slice();
      });
      if (Object.keys(related).length) payload.relationships = related;
      if (operation === "update" && !Object.keys(payload.assignments).length && !Object.keys(related).length) {
        const offersRelated = this.writeRelationships().some(([, spec]) => this.relationshipWriteOperations(spec, operation).length);
        errors.push(offersRelated ? "Choose at least one assignment or related record." : "Choose at least one assignment.");
      }
      this.writeExtensions(operation).forEach((spec) => {
        const state = (this.writeState.extensions || {})[spec.name];
        if (!state || !state.included) return;
        if (spec.boolean) {
          payload[spec.name] = state.text !== "false";
          return;
        }
        try {
          payload[spec.name] = JSON.parse(state.text);
        } catch (error) {
          errors.push(`${spec.name} must be valid JSON.`);
        }
      });
      if (this.writeState.retryKey && String(this.writeState.retryKey).trim()) {
        payload.retry_key = String(this.writeState.retryKey).trim();
      }
      if (this.writeState.rowRevision && String(this.writeState.rowRevision).trim() && ["update", "delete"].includes(operation)) {
        if (this.writeState.rowRevisionMode === "if-match") {
          if (count !== 1) errors.push("If-Match row revision applies only to single-row writes (expected_count = 1).");
        } else {
          payload.row_revision = String(this.writeState.rowRevision).trim();
        }
      }
      return {payload, errors};
    }

    actionInputValues(specs, rawValues, errors, prefix) {
      const values = {};
      this.actionInputSpecs(specs).forEach((spec) => {
        const label = `${prefix}${spec.label || humanize(spec.id)}`;
        const raw = rawValues[spec.id];
        const text = String(raw === undefined ? "" : raw).trim();
        if (!text) {
          if (spec.required) errors.push(`${label} is required.`);
          return;
        }
        let value = text;
        if (spec.type === "number") {
          const converted = this.coerceValue(text, "number", label);
          value = converted.value;
          if (converted.error) errors.push(converted.error);
          if (!converted.error && spec.minimum !== undefined && value < Number(spec.minimum)) errors.push(`${label} is below its minimum.`);
          if (!converted.error && spec.maximum !== undefined && value > Number(spec.maximum)) errors.push(`${label} is above its maximum.`);
        }
        if (spec.type === "lookup" && spec.value_type === "integer") {
          const converted = this.coerceValue(text, "integer", label);
          value = converted.value;
          if (converted.error) errors.push(converted.error);
        }
        if (spec.type === "select" && Array.isArray(spec.options) && spec.options.length
          && !spec.options.some((option) => String(option.value) === text)) errors.push(`${label} is not an available choice.`);
        if (spec.min_length !== undefined && text.length < Number(spec.min_length)) errors.push(`${label} is too short.`);
        if (spec.max_length !== undefined && text.length > Number(spec.max_length)) errors.push(`${label} is too long.`);
        values[spec.id] = value;
      });
      return values;
    }

    parseTargetIds(raw, errors, label) {
      const parts = String(raw || "").split(/[\s,]+/).map((value) => value.trim()).filter(Boolean);
      if (!parts.length) errors.push(`${label} requires at least one ID.`);
      const integerIds = (this.domain && this.domain.source && this.domain.source.columns
        && (this.domain.source.columns[this.domain.source.primary_key] || {}).type) === "integer";
      const ids = parts.map((value) => {
        if (integerIds && !/^\d+$/.test(value)) {
          errors.push(`${label} contains an invalid integer ID.`);
          return value;
        }
        return integerIds ? Number.parseInt(value, 10) : value;
      });
      if (new Set(ids.map(String)).size !== ids.length) errors.push(`${label} contains a repeated ID.`);
      if (ids.length > 1000) errors.push(`${label} exceeds the 1000-row action limit.`);
      return ids;
    }

    buildActionRequest() {
      const errors = [];
      const action = this.selectedAction();
      if (!action) return {path: this.actionPath, payload: {target: {ids: []}, inputs: {}}, errors: ["Choose an available action."]};
      if (action.remoteWriteV1) {
        const inputs = this.actionInputValues(action.inputs, this.actionState.inputs, errors, "");
        const payload = {};
        if (action.targetsSpec && Array.isArray(action.targetsSpec.key) && action.targetsSpec.key.length) {
          const keyField = action.targetsSpec.key[0];
          const fieldSpec = this.rootFields().find((f) => f.name === keyField);
          const isInt = fieldSpec && ["integer", "bigint", "int"].includes(fieldSpec.type);
          const parts = String(this.actionState.targetIds || "").split(/[\s,]+/).map((v) => v.trim()).filter(Boolean);
          const min = Number(action.targetsSpec.min ?? 1);
          const max = Number(action.targetsSpec.max ?? 1000);
          if (parts.length < min) errors.push(`Action target requires at least ${min} ID(s).`);
          if (parts.length > max) errors.push(`Action target allows at most ${max} ID(s).`);
          const targets = parts.map((raw) => {
            if (isInt) {
              if (!/^-?\d+$/.test(raw)) {
                errors.push(`Action target contains an invalid integer ID: ${raw}.`);
                return {[keyField]: raw};
              }
              return {[keyField]: Number.parseInt(raw, 10)};
            }
            return {[keyField]: raw};
          });
          const revision = String(this.actionState.rowRevision || "").trim();
          if (revision) {
            if (targets.length !== 1) {
              errors.push("Row revision in this form applies to a single target.");
            } else if (this.actionState.rowRevisionMode !== "if-match") {
              targets[0].row_revision = revision;
            }
          }
          payload.targets = targets;
        }
        if (Object.keys(inputs).length) payload.inputs = inputs;
        if (Array.isArray(this.actionState.returning) && this.actionState.returning.length) {
          payload.returning = this.actionState.returning.slice();
        }
        if (this.actionState.retryKey && String(this.actionState.retryKey).trim()) {
          payload.retry_key = String(this.actionState.retryKey).trim();
        }
        const path = this.actionPath.replace("{action}", encodeURIComponent(action.id));
        return {path, payload, errors};
      }
      const payload = {
        target: {ids: []},
        inputs: this.actionInputValues(action.inputs, this.actionState.inputs, errors, ""),
      };
      if (this.actionUsesGroups(action)) {
        const maximum = Number(action.selection.max_groups || 6);
        if (!this.actionState.groups.length) errors.push("Create at least one target group.");
        if (this.actionState.groups.length > maximum) errors.push(`This action allows at most ${maximum} groups.`);
        payload.groups = this.actionState.groups.map((group, index) => {
          const ids = this.parseTargetIds(group.ids, errors, `Group ${index + 1}`);
          payload.target.ids.push(...ids);
          return {
            index,
            selected_ids: ids,
            inputs: this.actionInputValues(action.selection.group_inputs, group.inputs, errors, `Group ${index + 1}: `),
          };
        });
        if (new Set(payload.target.ids.map(String)).size !== payload.target.ids.length) errors.push("A target ID may appear in only one group.");
      } else {
        payload.target.ids = this.parseTargetIds(this.actionState.targetIds, errors, "Action target");
      }
      const path = this.actionPath.replace("{action}", encodeURIComponent(action.id));
      return {path, payload, errors};
    }

    actionInputState(specs, values, label) {
      if (!isPlainObject(values)) throw new Error(`${label}inputs must be a JSON object.`);
      const specifications = new Map(this.actionInputSpecs(specs).map((spec) => [spec.id, spec]));
      const unknown = Object.keys(values).filter((name) => !specifications.has(name));
      if (unknown.length) throw new Error(`${label}unsupported inputs: ${unknown.join(", ")}.`);
      const raw = {};
      Object.entries(values).forEach(([name, value]) => {
        const spec = specifications.get(name);
        if (value === null || value === undefined || typeof value === "object") {
          throw new Error(`${label}${spec.label || humanize(name)} must be a scalar value.`);
        }
        if (String(value).trim() === "") throw new Error(`${label}${spec.label || humanize(name)} cannot be blank in imported JSON.`);
        raw[name] = String(value);
      });
      return raw;
    }

    actionIdsState(ids, label) {
      if (!Array.isArray(ids) || !ids.length) throw new Error(`${label} requires a non-empty IDs array.`);
      const integerIds = (this.domain && this.domain.source && this.domain.source.columns
        && (this.domain.source.columns[this.domain.source.primary_key] || {}).type) === "integer";
      return ids.map((value) => {
        if (integerIds && !/^\d+$/.test(String(value))) throw new Error(`${label} contains an invalid integer ID.`);
        if (!integerIds && !["string", "number"].includes(typeof value)) throw new Error(`${label} contains an ID this form cannot represent.`);
        const raw = String(value);
        if (/[\s,]/.test(raw)) throw new Error(`${label} contains an ID with whitespace or a comma that this form cannot represent.`);
        return raw;
      });
    }

    actionStateFromPayload(payload) {
      if (!isPlainObject(payload)) throw new Error("The action request must be a JSON object.");
      const action = this.selectedAction();
      if (!action) throw new Error("Choose an action before loading its JSON.");
      if (action.remoteWriteV1) {
        const unknown = onlyKeys(payload, ["targets", "inputs", "returning", "retry_key"]);
        if (unknown.length) throw new Error(`Unsupported action properties: ${unknown.join(", ")}.`);
        if (payload.retry_key !== undefined && typeof payload.retry_key !== "string") {
          throw new Error("retry_key must be a string.");
        }
        const rootNames = new Set(this.rootFields().map((field) => field.name));
        let returning = [];
        if (payload.returning !== undefined) {
          if (!Array.isArray(payload.returning) || payload.returning.some((f) => typeof f !== "string" || !rootNames.has(f))) {
            throw new Error("returning must contain only public root field names.");
          }
          returning = payload.returning.slice();
        }
        let targetIds = "";
        let rowRevision = "";
        if (action.targetsSpec && Array.isArray(action.targetsSpec.key) && action.targetsSpec.key.length) {
          const keyField = action.targetsSpec.key[0];
          if (!Array.isArray(payload.targets) || !payload.targets.length) {
            throw new Error("targets must be a non-empty array of keyed objects.");
          }
          const ids = payload.targets.map((entry, idx) => {
            if (!isPlainObject(entry) || !Object.prototype.hasOwnProperty.call(entry, keyField)) {
              throw new Error(`Target ${idx + 1} must include ${keyField}.`);
            }
            const extraKeys = onlyKeys(entry, [keyField, "row_revision"]);
            if (extraKeys.length) throw new Error(`Target ${idx + 1} has unsupported properties: ${extraKeys.join(", ")}.`);
            if (entry.row_revision !== undefined) {
              if (payload.targets.length !== 1 || typeof entry.row_revision !== "string") {
                throw new Error("This form supports row_revision on a single target only.");
              }
              rowRevision = entry.row_revision;
            }
            return String(entry[keyField]);
          });
          targetIds = ids.join(", ");
        } else if (payload.targets !== undefined) {
          throw new Error("This action does not take targets.");
        }
        const draft = {
          id: action.id,
          targetIds,
          inputs: payload.inputs === undefined ? {} : this.actionInputState(action.inputs, payload.inputs, ""),
          groups: [],
          retryKey: payload.retry_key || "",
          rowRevision,
          rowRevisionMode: "body",
          returning,
          rawDirty: false,
          response: null,
          preview: null,
        };
        const previous = this.actionState;
        this.actionState = draft;
        let model;
        try {
          model = this.buildActionRequest();
        } finally {
          this.actionState = previous;
        }
        if (model.errors.length) throw new Error(model.errors.join(" "));
        return draft;
      }
      const unknown = onlyKeys(payload, ["target", "inputs", "groups"]);
      if (unknown.length) throw new Error(`Unsupported action properties: ${unknown.join(", ")}.`);
      if (!isPlainObject(payload.target) || onlyKeys(payload.target, ["ids"]).length || !Object.prototype.hasOwnProperty.call(payload.target, "ids")) {
        throw new Error("target must be an object containing only ids.");
      }
      if (!Object.prototype.hasOwnProperty.call(payload, "inputs")) throw new Error("inputs must be provided as a JSON object.");
      const targetIds = this.actionIdsState(payload.target.ids, "Action target");
      const draft = {
        id: action.id,
        targetIds: "",
        inputs: this.actionInputState(action.inputs, payload.inputs, ""),
        groups: [],
        retryKey: "",
        rowRevision: "",
        rowRevisionMode: "body",
        returning: [],
        rawDirty: false,
        response: null,
        preview: null,
      };
      if (this.actionUsesGroups(action)) {
        if (!Array.isArray(payload.groups) || !payload.groups.length) throw new Error("This action requires a non-empty groups array.");
        draft.groups = payload.groups.map((group, index) => {
          if (!isPlainObject(group)) throw new Error(`Group ${index + 1} must be a JSON object.`);
          const extra = onlyKeys(group, ["index", "selected_ids", "inputs"]);
          if (extra.length) throw new Error(`Group ${index + 1} has unsupported properties: ${extra.join(", ")}.`);
          if (group.index !== index) throw new Error(`Group ${index + 1} must use index ${index}.`);
          if (!Object.prototype.hasOwnProperty.call(group, "selected_ids")) throw new Error(`Group ${index + 1} requires selected_ids.`);
          if (!Object.prototype.hasOwnProperty.call(group, "inputs")) throw new Error(`Group ${index + 1} requires inputs.`);
          return {
            ids: this.actionIdsState(group.selected_ids, `Group ${index + 1}`).join(", "),
            inputs: this.actionInputState(action.selection.group_inputs, group.inputs, `Group ${index + 1}: `),
          };
        });
        const groupedIds = draft.groups.flatMap((group) => group.ids.split(/,\s*/));
        if (targetIds.length !== groupedIds.length || targetIds.some((id, index) => id !== groupedIds[index])) {
          throw new Error("target.ids must match the grouped selected_ids in the same order.");
        }
      } else {
        if (payload.groups !== undefined) throw new Error("The selected action does not use target groups.");
        draft.targetIds = targetIds.join(", ");
      }

      const previous = this.actionState;
      this.actionState = draft;
      let model;
      try {
        model = this.buildActionRequest();
      } finally {
        this.actionState = previous;
      }
      if (model.errors.length) throw new Error(model.errors.join(" "));
      return draft;
    }

    loadActionPayloadIntoForm(payload) {
      this.actionState = this.actionStateFromPayload(payload);
      return this.actionState;
    }

    renderCorrectness(target, errors, success) {
      target.replaceChildren();
      if (!errors.length) {
        target.dataset.kind = "success";
        target.append(element("strong", "", success));
        return;
      }
      target.dataset.kind = "error";
      target.append(element("strong", "", `${errors.length} correction${errors.length === 1 ? "" : "s"} needed`));
      const list = element("ul", "");
      errors.forEach((error) => list.append(element("li", "", error)));
      target.append(list);
    }

    setMutationImportMessage(kind, message, messageKind) {
      const target = this.root.querySelector(`[data-sac-${kind}-import-message]`);
      if (!target) return;
      target.textContent = message || "";
      target.dataset.kind = messageKind || "";
      target.hidden = !message;
    }

    manualMutationModel(kind) {
      const isWrite = kind === "write";
      const editor = this.root.querySelector(isWrite ? "[data-sac-write-request]" : "[data-sac-action-request]");
      const errors = [];
      let payload = {};
      try {
        payload = JSON.parse(editor.value);
        if (!isPlainObject(payload)) errors.push(`The ${kind} request must be a JSON object.`);
      } catch (error) {
        errors.push(`Invalid JSON: ${error.message}`);
      }
      const action = isWrite ? null : this.selectedAction();
      if (!isWrite && !action) errors.push("Choose an action before sending its JSON.");
      return {
        payload,
        path: isWrite ? this.writePath : this.actionPath.replace("{action}", encodeURIComponent(action && action.id || "")),
        errors,
        manual: true,
      };
    }

    loadMutationRequestIntoForm(kind) {
      const isWrite = kind === "write";
      const editor = this.root.querySelector(isWrite ? "[data-sac-write-request]" : "[data-sac-action-request]");
      let payload;
      try {
        payload = JSON.parse(editor.value);
        if (isWrite) this.loadWritePayloadIntoForm(payload);
        else this.loadActionPayloadIntoForm(payload);
      } catch (error) {
        const state = isWrite ? this.writeState : this.actionState;
        state.rawDirty = true;
        const badge = this.root.querySelector(isWrite ? "[data-sac-write-edited]" : "[data-sac-action-edited]");
        if (badge) badge.hidden = false;
        if (isWrite) this.syncWriteRequest();
        else this.syncActionRequest();
        this.setMutationImportMessage(kind, `The ${kind} form cannot represent this JSON: ${error.message} The pasted JSON is unchanged and can still be sent in manual mode for server-side validation.`, "error");
        return false;
      }
      if (isWrite) this.renderWritePanel();
      else this.renderActionPanel();
      this.setMutationImportMessage(kind, `${humanize(kind)} form updated from the request JSON.`, "success");
      return true;
    }

    resetMutationJSON(kind) {
      const state = kind === "write" ? this.writeState : this.actionState;
      state.rawDirty = false;
      this.setMutationImportMessage(kind, "", "");
      return kind === "write" ? this.syncWriteRequest(true) : this.syncActionRequest(true);
    }

    mutationFormChanged(kind, render) {
      const state = kind === "write" ? this.writeState : this.actionState;
      state.rawDirty = false;
      this.setMutationImportMessage(kind, "", "");
      if (render) return kind === "write" ? this.renderWritePanel() : this.renderActionPanel();
      return kind === "write" ? this.syncWriteRequest(true) : this.syncActionRequest(true);
    }

    syncWriteRequest(force) {
      const editor = this.root.querySelector("[data-sac-write-request]");
      const badge = this.root.querySelector("[data-sac-write-edited]");
      if (this.writeState.rawDirty && !force) {
        const manual = this.manualMutationModel("write");
        this.renderCorrectness(this.root.querySelector("[data-sac-write-correctness]"), manual.errors, "Valid JSON in manual mode; the server will enforce the governed write contract.");
        this.root.querySelector("[data-sac-run-write]").disabled = Boolean(manual.errors.length);
        if (badge) badge.hidden = false;
        this.updateMutationCurl("write", manual.path);
        return manual;
      }
      const model = this.buildWriteRequest();
      editor.value = JSON.stringify(model.payload, null, 2);
      this.writeState.rawDirty = false;
      if (badge) badge.hidden = true;
      if (force) this.setMutationImportMessage("write", "", "");
      this.renderCorrectness(this.root.querySelector("[data-sac-write-correctness]"), model.errors, "This request matches the governed write contract.");
      this.root.querySelector("[data-sac-run-write]").disabled = Boolean(model.errors.length);
      this.updateMutationCurl("write", this.writePath);
      return model;
    }

    renderActionPreviewSummary() {
      const box = this.root.querySelector("[data-sac-action-preview-summary]");
      if (!box) return;
      const preview = this.actionState.preview;
      if (!preview || !preview.data) {
        box.hidden = true;
        box.replaceChildren();
        return;
      }
      box.hidden = false;
      box.replaceChildren();
      const data = preview.data;
      const rowCount = Array.isArray(data.rows) ? data.rows.length : 0;
      box.append(element("strong", "", `Action preview · ${rowCount} row${rowCount === 1 ? "" : "s"} affected (no data written)`));
      if (typeof data.token === "string" && data.token) {
        const tokenRow = element("div", "sac-preview-token-row");
        tokenRow.append(element("span", "", "Confirmation token:"), element("code", "", data.token));
        const copy = element("button", "sac-text-button", "Copy token");
        copy.type = "button";
        copy.dataset.sacCopyPreviewToken = data.token;
        tokenRow.append(copy);
        box.append(tokenRow);
      }
      if (data.below && typeof data.below === "object" && Object.keys(data.below).length) {
        const summary = Object.entries(data.below).map(([name, counts]) =>
          `${name}: +${counts.created ?? 0} ~${counts.changed ?? 0} -${counts.deleted ?? 0}`
        ).join(" · ");
        box.append(element("div", "", `Related rows: ${summary}`));
      }
    }

    syncActionRequest(force) {
      const editor = this.root.querySelector("[data-sac-action-request]");
      const badge = this.root.querySelector("[data-sac-action-edited]");
      const previewBtn = this.root.querySelector("[data-sac-preview-action]");
      const action = this.selectedAction();
      const canPreview = Boolean(this.previewActionPath && action && action.remoteWriteV1);
      if (this.actionState.rawDirty && !force) {
        const manual = this.manualMutationModel("action");
        this.root.querySelector("[data-sac-action-path]").textContent = manual.path;
        this.renderCorrectness(this.root.querySelector("[data-sac-action-correctness]"), manual.errors, "Valid JSON in manual mode; the server will enforce the published action contract.");
        this.root.querySelector("[data-sac-run-action]").disabled = Boolean(manual.errors.length);
        if (previewBtn) {
          previewBtn.hidden = !canPreview;
          previewBtn.disabled = Boolean(manual.errors.length);
        }
        if (badge) badge.hidden = false;
        this.updateMutationCurl("action", manual.path);
        return manual;
      }
      const model = this.buildActionRequest();
      editor.value = JSON.stringify(model.payload, null, 2);
      this.actionState.rawDirty = false;
      if (badge) badge.hidden = true;
      if (force) this.setMutationImportMessage("action", "", "");
      this.root.querySelector("[data-sac-action-path]").textContent = model.path;
      this.renderCorrectness(this.root.querySelector("[data-sac-action-correctness]"), model.errors, "This request matches the published action inputs.");
      this.root.querySelector("[data-sac-run-action]").disabled = Boolean(model.errors.length);
      if (previewBtn) {
        previewBtn.hidden = !canPreview;
        previewBtn.disabled = Boolean(model.errors.length);
      }
      this.updateMutationCurl("action", model.path);
      return model;
    }

    async runActionPreview() {
      const action = this.selectedAction();
      if (!action || !this.previewActionPath) return;
      const model = this.syncActionRequest();
      if (model.errors.length) return;
      const path = this.previewActionPath.replace("{action}", encodeURIComponent(action.id));
      const button = this.root.querySelector("[data-sac-preview-action]");
      const status = this.root.querySelector("[data-sac-action-status]");
      const output = this.root.querySelector("[data-sac-action-response]");
      if (button) { button.disabled = true; button.classList.add("is-running"); }
      status.textContent = "Previewing…";
      status.dataset.kind = "running";
      const started = performance.now();
      try {
        const headers = {
          "Content-Type": "application/json", Accept: "application/json",
          "X-CSRF-Token": this.csrfToken,
          ...this.mutationHeaders("action"),
        };
        const response = await this.transportFetch(path, {
          method: "POST", credentials: this.credentials,
          headers,
          body: JSON.stringify(model.payload),
        });
        const text = await response.text();
        let payload;
        try {
          payload = text ? JSON.parse(text) : null;
        } catch (_error) {
          payload = {ok: false, error: {code: "invalid_response", message: text || "Empty response", details: {}}};
        }
        output.textContent = JSON.stringify(payload, null, 2);
        status.textContent = `Preview ${response.status} ${response.statusText} · ${Math.round(performance.now() - started)} ms`;
        status.dataset.kind = response.ok ? "success" : "error";
        this.actionState.preview = response.ok ? payload : null;
        this.renderActionPreviewSummary();
      } catch (error) {
        output.textContent = JSON.stringify({ok: false, error: {code: "network_error", message: error.message, details: {}}}, null, 2);
        status.textContent = "Preview error";
        status.dataset.kind = "error";
        this.actionState.preview = null;
        this.renderActionPreviewSummary();
      } finally {
        if (button) button.classList.remove("is-running");
        this.syncActionRequest();
      }
    }

    async runMutation(kind) {
      const isWrite = kind === "write";
      const model = isWrite ? this.syncWriteRequest() : this.syncActionRequest();
      if (model.errors.length) return;
      const path = isWrite ? this.writePath : model.path;
      const button = this.root.querySelector(isWrite ? "[data-sac-run-write]" : "[data-sac-run-action]");
      const status = this.root.querySelector(isWrite ? "[data-sac-write-status]" : "[data-sac-action-status]");
      const output = this.root.querySelector(isWrite ? "[data-sac-write-response]" : "[data-sac-action-response]");
      button.disabled = true;
      button.classList.add("is-running");
      status.textContent = "Sending…";
      status.dataset.kind = "running";
      const started = performance.now();
      try {
        const headers = {
          "Content-Type": "application/json", Accept: "application/json",
          "X-CSRF-Token": this.csrfToken,
        };
        Object.entries(this.mutationHeaders(kind)).forEach(([name, value]) => {
          if (String(value || "").trim()) headers[name] = String(value);
        });
        const response = await this.transportFetch(path, {
          method: "POST", credentials: this.credentials,
          headers,
          body: JSON.stringify(model.payload),
        });
        const text = await response.text();
        let payload;
        try {
          payload = text ? JSON.parse(text) : null;
        } catch (_error) {
          payload = {ok: false, error: {code: "invalid_response", message: text || "Empty response", details: {}}};
        }
        output.textContent = JSON.stringify(payload, null, 2);
        status.textContent = `${response.status} ${response.statusText} · ${Math.round(performance.now() - started)} ms`;
        status.dataset.kind = response.ok ? "success" : "error";
        if (isWrite) this.writeState.response = payload;
        else this.actionState.response = payload;
      } catch (error) {
        output.textContent = JSON.stringify({ok: false, error: {code: "network_error", message: error.message, details: {}}}, null, 2);
        status.textContent = "Network error";
        status.dataset.kind = "error";
      } finally {
        button.classList.remove("is-running");
        button.disabled = Boolean((isWrite ? this.syncWriteRequest() : this.syncActionRequest()).errors.length);
      }
    }

    onClick(event) {
      const addGroup = event.target.closest("[data-sac-add-group]");
      if (addGroup) return this.aggregateControl({dataset:{sacAggregateControl:"add-group"}, value:addGroup.dataset.sacAddGroup});
      const addMeasure = event.target.closest("[data-sac-add-measure]");
      if (addMeasure) return this.addAggregateMeasure(addMeasure.dataset.fn, addMeasure.dataset.sacAddMeasure);
      const aggregateAction = event.target.closest("[data-sac-aggregate-action]");
      if (aggregateAction) return this.aggregateAction(aggregateAction);
      const nestedAction = event.target.closest("[data-sac-nested-action]");
      if (nestedAction) return this.nestedAction(nestedAction);
      if (event.target.closest("[data-sac-nested-new]")) {
        this.nestedState = null; return this.selectQueryProfile("nested", true);
      }
      for (const action of ["restore", "link", "save", "private"]) {
        if (event.target.closest(`[data-sac-nested-${action}]`)) return this.nestedStateAction(action);
      }
      const mainTab = event.target.closest("[data-sac-main-tab]");
      if (mainTab) return this.switchMainTab(mainTab.dataset.sacMainTab);
      const resultTab = event.target.closest("[data-sac-result-tab]");
      if (resultTab) return this.switchResultTab(resultTab.dataset.sacResultTab);
      const addField = event.target.closest("[data-sac-add-field]");
      if (addField) {
        this.state.selectedFields.push(this.newSelectedField(addField.dataset.sacAddField));
        this.changed();
        return;
      }
      const fieldAction = event.target.closest("[data-sac-field-action]");
      if (fieldAction) return this.moveField(fieldAction.closest("[data-selection-id]").dataset.selectionId, fieldAction.dataset.sacFieldAction);
      const addFilter = event.target.closest("[data-sac-add-filter]");
      if (addFilter) {
        if (this.queryProfile === "aggregate") return this.aggregateControl({dataset:{sacAggregateControl:"add-filter"}, value:addFilter.dataset.sacAddFilter});
        const initialField = this.filterFieldMap.get(addFilter.dataset.sacAddFilter);
        if (!initialField) return;
        this.state.filters.push({
          id: String(this.nextFilterId++),
          field: initialField.path,
          op: initialFilterOperator(initialField, this.advertisedFilterOperators()),
          value: initialField.type === "boolean" ? "true" : "",
          end: "",
        });
        this.changed();
        return;
      }
      const removeFilter = event.target.closest("[data-sac-remove-filter]");
      if (removeFilter) {
        if (removeFilter.closest("[data-filter-id]")?.dataset.filterProfile === "aggregate") return this.aggregateChanged(state => {state.filters=state.filters.filter(f=>f.id !== removeFilter.dataset.sacRemoveFilter);});
        this.state.filters = this.state.filters.filter((filter) => filter.id !== removeFilter.dataset.sacRemoveFilter);
        this.changed();
        return;
      }
      if (event.target.closest("[data-sac-add-order]")) {
        if (this.queryProfile === "aggregate") {
          if (!this.aggregateCanSort()) return;
          const fields = this.aggregateSortFields(); if (!fields.length) return;
          return this.aggregateChanged(state => {
            while (state.orders.some(order => order.id === `aggregate-order-${this.nextOrderId}`)) this.nextOrderId++;
            state.orders.push({id:`aggregate-order-${this.nextOrderId++}`,field:fields[0].path,direction:"asc"});
          });
        }
        const sortable = this.sortFields();
        if (!sortable.length || this.state.ordering) return;
        this.state.orders.push({id: String(this.nextOrderId++), field: sortable[0].path, direction: "asc"});
        this.changed();
        return;
      }
      const removeOrder = event.target.closest("[data-sac-remove-order]");
      if (removeOrder) {
        if (this.queryProfile === "aggregate") return this.aggregateChanged(state => {state.orders = state.orders.filter(order => order.id !== removeOrder.dataset.sacRemoveOrder);});
        this.state.orders = this.state.orders.filter((order) => order.id !== removeOrder.dataset.sacRemoveOrder);
        this.changed();
        return;
      }
      const clearClock = event.target.closest("[data-sac-as-of-clear]");
      if (clearClock) {
        const profile = clearClock.dataset.sacAsOfClear;
        this.changeAsOf("", profile);
        this.refreshAsOf(clearClock.closest("[data-sac-as-of-control]"), profile);
        return;
      }
      const toggleClock = event.target.closest("[data-sac-as-of-toggle]");
      if (toggleClock) return this.toggleAsOfTime(toggleClock.closest("[data-sac-as-of-control]"), toggleClock.dataset.sacAsOfToggle);
      const quickClock = event.target.closest("[data-sac-as-of-quick-pick]");
      if (quickClock) {
        const profile = quickClock.dataset.sacAsOfProfile;
        const pick = quickClock.dataset.sacAsOfQuickPick;
        const token = AS_OF_QUICK_PICKS.find(([key]) => key === pick)?.[2];
        this.changeAsOf(this.asOfTokens(profile).includes(token) ? token : asOfQuickPick(pick, this.asOfNow()), profile);
        this.refreshAsOf(quickClock.closest("[data-sac-as-of-control]"), profile);
        return;
      }
      if (event.target.closest("[data-sac-root-restore]")) return this.rootStateAction("restore");
      if (event.target.closest("[data-sac-root-link]")) return this.rootStateAction("link");
      if (event.target.closest("[data-sac-root-save]")) return this.rootStateAction("save");
      if (event.target.closest("[data-sac-root-private]")) return this.rootStateAction("private");
      if (event.target.closest("[data-sac-load-json]")) return this.loadRequestIntoChooser();
      if (event.target.closest("[data-sac-reset-json]")) return this.syncRequest(true);
      if (event.target.closest("[data-sac-run]")) return this.run();
      if (event.target.closest("[data-sac-cancel-query]")) return this.cancelQuery();
      if (event.target.closest("[data-sac-next-page]")) return this.goToPage("next");
      if (event.target.closest("[data-sac-previous-page]")) return this.goToPage("previous");
      if (event.target.closest("[data-sac-add-write-filter]")) {
        const primaryKey = this.domain && this.domain.source && this.domain.source.primary_key || "id";
        this.writeState.filters.push({field: primaryKey, op: "eq", value: ""});
        return this.mutationFormChanged("write", true);
      }
      const removeWriteFilter = event.target.closest("[data-sac-remove-write-filter]");
      if (removeWriteFilter) {
        this.writeState.filters.splice(Number(removeWriteFilter.dataset.sacRemoveWriteFilter), 1);
        return this.mutationFormChanged("write", true);
      }
      if (event.target.closest("[data-sac-add-action-group]")) {
        this.actionState.groups.push({ids: "", inputs: {}});
        return this.mutationFormChanged("action", true);
      }
      const removeActionGroup = event.target.closest("[data-sac-remove-action-group]");
      if (removeActionGroup) {
        this.actionState.groups.splice(Number(removeActionGroup.dataset.sacRemoveActionGroup), 1);
        return this.mutationFormChanged("action", true);
      }
      if (event.target.closest("[data-sac-load-write-json]")) return this.loadMutationRequestIntoForm("write");
      if (event.target.closest("[data-sac-reset-write-json]")) return this.resetMutationJSON("write");
      if (event.target.closest("[data-sac-load-action-json]")) return this.loadMutationRequestIntoForm("action");
      if (event.target.closest("[data-sac-reset-action-json]")) return this.resetMutationJSON("action");
      if (event.target.closest("[data-sac-generate-write-retry-key]")) {
        this.writeState.retryKey = generateRetryKey();
        return this.mutationFormChanged("write", true);
      }
      if (event.target.closest("[data-sac-generate-action-retry-key]")) {
        this.actionState.retryKey = generateRetryKey();
        return this.mutationFormChanged("action", true);
      }
      const lookupRun = event.target.closest("[data-sac-lookup-run]");
      if (lookupRun) return this.runLookupHelper(lookupRun);
      const lookupPick = event.target.closest("[data-sac-lookup-pick]");
      if (lookupPick) {
        const kind = lookupPick.dataset.sacLookupKind;
        const fieldId = lookupPick.dataset.sacLookupField;
        const key = lookupPick.dataset.sacLookupKey;
        if (kind === "write") {
          this.writeState.included[fieldId] = true;
          this.writeState.assignments[fieldId] = key;
          return this.mutationFormChanged("write", true);
        }
        this.actionState.inputs[fieldId] = key;
        return this.mutationFormChanged("action", true);
      }
      const copyPreviewToken = event.target.closest("[data-sac-copy-preview-token]");
      if (copyPreviewToken) return this.copy(copyPreviewToken.dataset.sacCopyPreviewToken || "", copyPreviewToken);
      if (event.target.closest("[data-sac-preview-action]")) return this.runActionPreview();
      if (event.target.closest("[data-sac-run-write]")) return this.runMutation("write");
      if (event.target.closest("[data-sac-run-action]")) return this.runMutation("action");
      if (event.target.closest("[data-sac-copy-write]")) return this.copy(this.root.querySelector("[data-sac-write-request]").value, event.target);
      if (event.target.closest("[data-sac-copy-action]")) return this.copy(this.root.querySelector("[data-sac-action-request]").value, event.target);
      if (event.target.closest("[data-sac-copy-write-curl]")) return this.copy(this.root.querySelector("[data-sac-write-curl]").textContent, event.target);
      if (event.target.closest("[data-sac-copy-action-curl]")) return this.copy(this.root.querySelector("[data-sac-action-curl]").textContent, event.target);
      if (event.target.closest("[data-sac-copy-link]")) return this.copyRequestLink(event.target);
      if (event.target.closest("[data-sac-copy-request]")) return this.copy(this.root.querySelector("[data-sac-request]").value, event.target);
      if (event.target.closest("[data-sac-copy-response]")) return this.copy(this.root.querySelector("[data-sac-response-json]").textContent, event.target);
      if (event.target.closest("[data-sac-copy-curl]")) return this.copy(this.root.querySelector("[data-sac-curl]").textContent, event.target);
      if (event.target.closest("[data-sac-copy-domain]")) return this.copy(JSON.stringify(this.contractDocument(), null, 2), event.target);
      if (event.target.closest("[data-sac-copy-openapi]")) return this.copy(JSON.stringify(this.openapi, null, 2), event.target);
    }

    onChange(event) {
      const target = event.target;
      if (target.matches("[data-sac-pin-domain]")) {
        if (!this.supportsOptionalDomainPin()) return;
        const editor = this.root.querySelector("[data-sac-request]");
        try {
          const request = global.SelectoCanonicalClient.parseStrictJSON(editor.value);
          if (!this.matchesPinEnvelope(request)) throw new Error("Load a matching envelope into the chooser before changing its pins.");
          (this.pinDomains ??= {})[this.queryProfile] = target.checked;
          if (target.checked) {
            const features = this.queryProfile === "aggregate" ? this.aggregateFeatures : this.nestedDetailContext?.features;
            request.domain = {fingerprint: this.queryProfile === "flat" ? this.manifest.domain.fingerprint : features.domain.fingerprint};
            if (this.queryProfile === "aggregate") request.features = {revision: features.revision};
          } else { delete request.domain; delete request.features; }
          editor.value = JSON.stringify(request, null, 2);
          this.updateCurl();
        } catch (error) { this.setImportMessage(error.message, "error"); }
        this.renderDomainPin();
        return;
      }

      if (target.matches("[data-sac-period-part]")) return this.editPeriod(target);
      if (this.queryProfile === "aggregate" && (target.matches("[data-sac-order-field]") || target.matches("[data-sac-order-direction]"))) {
        const id = target.closest("[data-order-id]").dataset.orderId;
        return this.aggregateChanged(state => {
          const order = state.orders.find(order => order.id === id);
          if (!order) return;
          if (target.matches("[data-sac-order-field]")) {
            this.aggregateAliasOwners?.delete(order);
            order.field = target.value;
          } else order.direction = target.value;
        });
      }
      if (target.closest?.("[data-filter-id]")?.dataset.filterProfile === "aggregate") return this.aggregateFilterEdit(target);
      if (target.matches("[data-sac-as-of]")) return this.editAsOf(target);
      if (target.matches("[data-sac-aggregate-control]")) return this.aggregateControl(target);
      if (target.matches("[data-sac-nested-control]")) return this.nestedControl(target);
      if (target.matches("[data-sac-query-method]")) {
        this.setQueryMethod(target.value);
        return this.renderAll();
      }
      if (target.matches("[data-sac-write-operation]")) {
        this.writeState.operation = target.value;
        this.writeState.assignments = {};
        this.writeState.included = {};
        this.writeState.extensions = {};
        this.writeState.conflictTarget = [];
        this.writeState.updateFields = [];
        if (["update", "delete"].includes(target.value) && !this.writeState.filters.length) {
          const primaryKey = this.domain && this.domain.source && this.domain.source.primary_key || "id";
          this.writeState.filters = [{field: primaryKey, op: "eq", value: ""}];
        }
        return this.mutationFormChanged("write", true);
      }
      if (target.matches("[data-sac-write-relationship]")) {
        this.writeState.relationships[target.dataset.sacWriteRelationship].enabled = target.checked;
        return this.mutationFormChanged("write", true);
      }
      if (target.matches("[data-sac-write-relationship-operation]")) {
        const state = this.writeState.relationships[target.dataset.sacWriteRelationshipOperation];
        state.operation = target.value;
        state.assignments = {};
        state.included = {};
        return this.mutationFormChanged("write", true);
      }
      if (target.matches("[data-sac-write-relationship-include]")) {
        const state = this.writeState.relationships[target.dataset.sacWriteRelationshipInclude];
        state.included[target.dataset.field] = target.checked;
        return this.mutationFormChanged("write", true);
      }
      if (target.matches("[data-sac-write-include]")) {
        this.writeState.included[target.dataset.sacWriteInclude] = target.checked;
        return this.mutationFormChanged("write", true);
      }
      if (target.matches("[data-sac-write-alternative]")) {
        this.chooseWriteAlternative(target.dataset.sacWriteAlternative, target.value);
        return this.mutationFormChanged("write", true);
      }
      if (target.matches("[data-sac-write-extension-choice]")) {
        this.chooseWriteExtensionExample(target.dataset.sacWriteExtensionChoice, target.value);
        return this.mutationFormChanged("write", true);
      }
      if (target.matches("[data-sac-write-extension-include]")) {
        const name = target.dataset.sacWriteExtensionInclude;
        const state = this.writeState.extensions[name];
        const spec = this.writeExtensions().find((candidate) => candidate.name === name);
        state.included = target.checked;
        if (state.included && !state.text && spec) state.text = this.writeExtensionExample(spec);
        return this.mutationFormChanged("write", true);
      }
      if (target.matches("[data-sac-write-extension]")) {
        this.writeState.extensions[target.dataset.sacWriteExtension].text = target.value;
        return this.mutationFormChanged("write", false);
      }
      if (target.matches("[data-sac-write-returning]")) {
        this.writeState.returning = Array.from(target.selectedOptions).map((option) => option.value);
        return this.mutationFormChanged("write", false);
      }
      if (target.matches("[data-sac-write-relationship-returning]")) {
        this.writeState.relationships[target.dataset.sacWriteRelationshipReturning].returning = Array.from(target.selectedOptions).map((option) => option.value);
        return this.mutationFormChanged("write", false);
      }
      if (target.matches("[data-sac-write-conflict]")) {
        this.writeState.conflictTarget = Array.from(target.selectedOptions).map((option) => option.value);
        return this.mutationFormChanged("write", false);
      }
      if (target.matches("[data-sac-write-update-fields]")) {
        this.writeState.updateFields = Array.from(target.selectedOptions).map((option) => option.value);
        return this.mutationFormChanged("write", false);
      }
      if (target.matches("[data-sac-write-filter-field]")) {
        this.writeState.filters[Number(target.closest("[data-write-filter-index]").dataset.writeFilterIndex)].field = target.value;
        return this.mutationFormChanged("write", true);
      }
      if (target.matches("[data-sac-write-filter-op]")) {
        const filter = this.writeState.filters[Number(target.closest("[data-write-filter-index]").dataset.writeFilterIndex)];
        filter.op = target.value;
        return this.mutationFormChanged("write", true);
      }
      if (target.matches("[data-sac-write-row-revision-mode]")) {
        this.writeState.rowRevisionMode = target.value;
        return this.mutationFormChanged("write", false);
      }
      if (target.matches("[data-sac-action-id]")) {
        this.actionState = {
          id: target.value, targetIds: "", inputs: {}, groups: [],
          retryKey: "", rowRevision: "", rowRevisionMode: "body", returning: [],
          rawDirty: false, response: null, preview: null,
        };
        this.ensureActionGroups();
        return this.mutationFormChanged("action", true);
      }
      if (target.matches("[data-sac-action-row-revision-mode]")) {
        this.actionState.rowRevisionMode = target.value;
        return this.mutationFormChanged("action", false);
      }
      if (target.matches("[data-sac-action-returning]")) {
        this.actionState.returning = Array.from(target.selectedOptions).map((option) => option.value);
        return this.mutationFormChanged("action", false);
      }
      if (target.matches("[data-sac-action-input]")) {
        this.actionState.inputs[target.dataset.sacActionInput] = target.value;
        return this.mutationFormChanged("action", false);
      }
      if (target.matches("[data-sac-action-group-input]")) {
        this.actionState.groups[Number(target.dataset.groupIndex)].inputs[target.dataset.sacActionGroupInput] = target.value;
        return this.mutationFormChanged("action", false);
      }
      if (target.matches("[data-sac-date-format]")) {
        this.state.dateFormat = target.value;
        return this.syncRequest(true);
      }
      if (target.matches("[data-sac-mode]")) this.state.mode = target.value;
      else if (target.matches("[data-sac-projection]")) this.state.projection = target.value;
      else if (target.matches("[data-sac-view]")) this.state.view = target.value;
      else if (target.matches("[data-sac-segment-choice]")) {
        this.setUngroupedSegments(Array.from(this.root.querySelectorAll("[data-sac-segment-choice]:checked"))
          .filter((choice) => !choice.disabled).map((choice) => choice.value));
      }
      else if (target.matches("[data-sac-segment-group]")) {
        if (!this.setSegmentGroupChoice(target.dataset.sacSegmentGroup, target.dataset.sacSegmentUnset === "true" ? null : target.value)) return;
      }
      else if (target.matches("[data-sac-ordering]")) this.state.ordering = target.value;
      else if (target.matches("[data-sac-row-format]")) this.state.rowFormat = target.value;
      else if (target.matches("[data-sac-response-format]")) {
        const previous = this.responseFormat(this.state.responseFormat);
        this.state.responseFormat = target.value;
        const format = this.responseFormat(this.state.responseFormat);
        const oldSuffix = `.${previous.extension}`;
        this.state.responseFilename = this.state.responseFilename.toLowerCase().endsWith(oldSuffix.toLowerCase())
          ? `${this.state.responseFilename.slice(0, -oldSuffix.length)}.${format.extension}`
          : suggestedDownloadFilename(this.contractName(), format.extension);
        this.renderResponseFileOptions();
        this.updateCurl();
        return;
      }
      else if (target.matches("[data-sac-field-format]")) {
        const selection = this.selectedFieldFor(target);
        selection.format = target.value;
      }
      else if (target.matches("[data-sac-subtable]")) {
        const values = new Set(this.state.subtables);
        if (target.checked) values.add(target.value);
        else values.delete(target.value);
        this.state.subtables = Array.from(values).sort();
      }
      else if (target.matches("[data-sac-filter-op]")) {
        const filter = this.filterFor(target);
        filter.op = target.value;
        this.periodPrecisions.delete(filter);
        const field = this.filterFieldMap.get(filter.field);
        if (filter.op === "date_shortcut") filter.value = "this_week";
        else if (field && field.type === "boolean") filter.value = "true";
        else filter.value = "";
        filter.end = "";
      } else if (target.matches("[data-sac-filter-value]")) {
        this.filterFor(target).value = target.multiple
          ? Array.from(target.selectedOptions).map((option) => option.value).join(", ")
          : target.value;
        this.syncRequest(true);
        return;
      } else if (target.matches("[data-sac-order-field]")) this.orderFor(target).field = target.value;
      else if (target.matches("[data-sac-order-direction]")) this.orderFor(target).direction = target.value;
      else return;
      this.changed();
    }

    onKeyDown(event) {
      if (event.key === "Enter" && !event.isComposing && event.target.dataset?.sacAggregateControl === "pivot-value-input") {
        event.preventDefault(); this.addAggregatePivotValue();
      }
      if (event.key === "Enter" && !event.isComposing && event.target.matches?.("[data-sac-lookup-query]")) {
        event.preventDefault();
        const box = event.target.closest("[data-sac-lookup-box]");
        const run = box && box.querySelector("[data-sac-lookup-run]");
        if (run) this.runLookupHelper(run);
      }
    }

    onInput(event) {
      const target = event.target;
      if (target.matches("[data-sac-period-part]")) return this.editPeriod(target);
      if (target.closest?.("[data-filter-id]")?.dataset.filterProfile === "aggregate") return this.aggregateFilterEdit(target);
      if (target.matches("[data-sac-as-of]")) return this.editAsOf(target);
      if (target.matches("[data-sac-aggregate-control]") && target.tagName === "INPUT" && target.type !== "checkbox") return this.aggregateControl(target);
      if (target.matches("[data-sac-nested-control]") && target.tagName === "INPUT") return this.nestedControl(target);
      if (target.matches("[data-sac-resource-id]")) {
        this.state.resourceId = target.value;
        return this.syncRequest(true);
      }
      if (target.matches("[data-sac-write-field]")) {
        this.writeState.assignments[target.dataset.sacWriteField] = target.value;
        return this.mutationFormChanged("write", false);
      }
      if (target.matches("[data-sac-write-header]")) {
        this.writeState.headers[target.dataset.sacWriteHeader] = target.value;
        return this.mutationFormChanged("write", false);
      }
      if (target.matches("[data-sac-write-extension]")) {
        this.writeState.extensions[target.dataset.sacWriteExtension].text = target.value;
        return this.mutationFormChanged("write", false);
      }
      if (target.matches("[data-sac-write-relationship-field]")) {
        const state = this.writeState.relationships[target.dataset.sacWriteRelationshipField];
        state.assignments[target.dataset.field] = target.value;
        return this.mutationFormChanged("write", false);
      }
      if (target.matches("[data-sac-write-expected]")) {
        this.writeState.expectedCount = target.value;
        return this.mutationFormChanged("write", false);
      }
      if (target.matches("[data-sac-write-retry-key]")) {
        this.writeState.retryKey = target.value;
        return this.mutationFormChanged("write", false);
      }
      if (target.matches("[data-sac-write-row-revision]")) {
        this.writeState.rowRevision = target.value;
        return this.mutationFormChanged("write", false);
      }
      if (target.matches("[data-sac-write-filter-value]")) {
        this.writeState.filters[Number(target.closest("[data-write-filter-index]").dataset.writeFilterIndex)].value = target.value;
        return this.mutationFormChanged("write", false);
      }
      if (target.matches("[data-sac-action-target-ids]")) {
        this.actionState.targetIds = target.value;
        return this.mutationFormChanged("action", false);
      }
      if (target.matches("[data-sac-action-retry-key]")) {
        this.actionState.retryKey = target.value;
        return this.mutationFormChanged("action", false);
      }
      if (target.matches("[data-sac-action-row-revision]")) {
        this.actionState.rowRevision = target.value;
        return this.mutationFormChanged("action", false);
      }
      if (target.matches("[data-sac-action-group-ids]")) {
        this.actionState.groups[Number(target.dataset.sacActionGroupIds)].ids = target.value;
        return this.mutationFormChanged("action", false);
      }
      if (target.matches("[data-sac-action-input]")) {
        this.actionState.inputs[target.dataset.sacActionInput] = target.value;
        return this.mutationFormChanged("action", false);
      }
      if (target.matches("[data-sac-action-group-input]")) {
        this.actionState.groups[Number(target.dataset.groupIndex)].inputs[target.dataset.sacActionGroupInput] = target.value;
        return this.mutationFormChanged("action", false);
      }
      if (target.matches("[data-sac-write-request]")) {
        this.writeState.rawDirty = true;
        this.setMutationImportMessage("write", "", "");
        return this.syncWriteRequest();
      }
      if (target.matches("[data-sac-action-request]")) {
        this.actionState.rawDirty = true;
        this.setMutationImportMessage("action", "", "");
        return this.syncActionRequest();
      }
      if (target.matches("[data-sac-group-search]")) return this.renderAvailableFields("group", this.aggregateGroupFields());
      if (target.matches("[data-sac-measure-search]")) return this.renderAggregateMeasureList();
      if (target.matches("[data-sac-field-search]")) return this.renderFieldList();
      if (target.matches("[data-sac-filter-search]")) return this.renderFilterFieldList();
      if (target.matches("[data-sac-response-filename]")) {
        this.state.responseFilename = target.value;
        const validation = validateDownloadFilename(
          this.state.responseFilename, this.responseFormat(this.state.responseFormat),
        );
        target.setCustomValidity(validation.error);
        this.updateCurl();
        return;
      }
      if (target.matches("[data-sac-root-mode]")) return this.selectQueryProfile(target.value);
      if (target.matches("[data-sac-root-state]")) { this.rootRestoreSequence = (this.rootRestoreSequence || 0) + 1; return; }
      if (target.matches("[data-sac-nested-state]")) {
        this.nestedRestoreSequence = (this.nestedRestoreSequence || 0) + 1;
        this.nestedBlocked = true;
        this.nestedInitialError = null;
        if (this.queryProfile === "nested") {
          this.cancelQuery(); this.nestedResult = null; this.state.response = null;
          this.clearQueryResult(); this.renderNestedBuilder();
          this.root.querySelector("[data-sac-run]").disabled = true;
          this.setImportMessage("Nested state edited. Restore valid state or explicitly start a new draft before Run.", "error");
        }
        return;
      }
      if (target.matches("[data-sac-request]")) {
        try {
          const payload = global.SelectoCanonicalClient.parseStrictJSON(target.value);
          if (this.queryProfile === "flat" && (payload.schema === "selecto.spa.query-request/v1" || payload.version === 2 && payload.domainId)) {
            (this.pinDomains ??= {}).flat = this.flatRequestPinned(payload);
            this.renderDomainPin();
          } else if (this.matchesPinEnvelope(payload)) {
            (this.pinDomains ??= {})[this.queryProfile] = Object.hasOwn(payload, "domain") || Object.hasOwn(payload, "features");
            this.renderDomainPin();
          }
        } catch (_) { /* Retain the control state while JSON is incomplete. */ }
        this.nestedRestoreSequence = (this.nestedRestoreSequence || 0) + 1;
        this.rootRestoreSequence = (this.rootRestoreSequence || 0) + 1;
        this.nestedInitialError = null;
        this.state.rawDirty = true;
        if (this.queryProfile === "aggregate" || this.queryProfile === "nested" && !this.nestedBlocked) this.root.querySelector("[data-sac-run]").disabled = false;
        this.root.querySelector("[data-sac-edited]").hidden = false;
        this.setImportMessage("", "");
        this.updateCurl();
        return;
      }
      if (target.matches("[data-sac-field-alias]")) {
        this.selectedFieldFor(target).alias = target.value;
      }
      else if (target.matches("[data-sac-parameter]")) this.state.parameters[target.dataset.sacParameter] = target.value;
      else if (target.matches("[data-sac-filter-value]")) this.filterFor(target).value = target.multiple
        ? Array.from(target.selectedOptions).map((option) => option.value).join(", ")
        : target.value;
      else if (target.matches("[data-sac-filter-end]")) this.filterFor(target).end = target.value;
      else if (target.matches("[data-sac-limit]")) this.state.limit = target.value;
      else if (target.matches("[data-sac-offset]")) this.state.offset = target.value;
      else if (target.matches("[data-sac-timezone]")) { this.state.timezone = target.value; this.renderTimezone(); }
      else return;
      this.syncRequest(true);
    }

    filterFor(target) {
      const id = target.closest("[data-filter-id]").dataset.filterId;
      const profile = target.closest("[data-filter-id]").dataset.filterProfile;
      return (profile === "aggregate" ? this.aggregateState.filters : this.state.filters).find((filter) => filter.id === id);
    }

    orderFor(target) {
      const id = target.closest("[data-order-id]").dataset.orderId;
      return this.state.orders.find((order) => order.id === id);
    }

    selectedFieldFor(target) {
      const id = target.closest("[data-selection-id]").dataset.selectionId;
      return this.state.selectedFields.find((selection) => selection.id === id);
    }

    moveField(id, action) {
      const index = this.state.selectedFields.findIndex((selection) => selection.id === id);
      if (index < 0) return;
      if (action === "configure") {
        this.state.configuredField = this.state.configuredField === id ? "" : id;
        this.renderSelectedFields();
        return;
      }
      if (action === "remove") {
        this.state.selectedFields.splice(index, 1);
        if (this.state.configuredField === id) this.state.configuredField = "";
      }
      if (action === "up" && index > 0) [this.state.selectedFields[index - 1], this.state.selectedFields[index]] = [this.state.selectedFields[index], this.state.selectedFields[index - 1]];
      if (action === "down" && index < this.state.selectedFields.length - 1) [this.state.selectedFields[index + 1], this.state.selectedFields[index]] = [this.state.selectedFields[index], this.state.selectedFields[index + 1]];
      this.changed();
    }

    changed() {
      this.state.rawDirty = false;
      this.setImportMessage("", "");
      this.renderAll();
    }

    switchMainTab(name) {
      this.root.querySelectorAll("[data-sac-main-tab]").forEach((button) => button.classList.toggle("is-active", button.dataset.sacMainTab === name));
      this.root.querySelectorAll("[data-sac-main-panel]").forEach((panel) => (panel.hidden = panel.dataset.sacMainPanel !== name));
    }

    switchResultTab(name) {
      this.root.querySelectorAll("[data-sac-result-tab]").forEach((button) => button.classList.toggle("is-active", button.dataset.sacResultTab === name));
      this.root.querySelectorAll("[data-sac-result-panel]").forEach((panel) => (panel.hidden = panel.dataset.sacResultPanel !== name));
      this.root.querySelector("[data-sac-empty-response]").hidden = Boolean(this.state.response);
    }

    async run() {
      if (this.queryProfile === "aggregate") return this.runAggregate();
      if (this.queryProfile !== "nested" && this.state.queryMethod === "get" && this.resourcePath) {
        return this.runResource();
      }
      const editor = this.root.querySelector("[data-sac-request]");
      let request;
      if (this.queryProfile === "nested" && this.nestedBlocked && this.nestedInitialError && !(this.blockedInitialRequestText && editor.value === this.blockedInitialRequestText)) {
        const refusal = global.SelectoCanonicalClient.nestedDetailRefusal(this.nestedInitialError);
        const error = refusal ? nestedError("Nested state remains blocked. Restore valid state or start a new draft.", refusal.reason) : this.nestedInitialError;
        this.setStatus(error.message, "error", error);
        this.showLocalError(error.message, error);
        return;
      }
      try {
        if (this.blockedInitialRequestText && editor.value === this.blockedInitialRequestText) throw this.queryProfile === "nested" ? nestedError("URL state remains blocked. Restore valid bound state or explicitly start a new query.", global.SelectoCanonicalClient.nestedDetailRefusal(this.nestedInitialError)?.reason || "invalid-nested-state") : new Error("URL state remains blocked. Restore valid bound state or explicitly start a new query.");
        request = this.remoteMode ? global.SelectoCanonicalClient.parseStrictJSON(editor.value) : JSON.parse(editor.value);
        this.validateQueryContext(request);
        if (!this.state.rawDirty) this.applyAsOf({}, this.asOfValue());
      } catch (error) {
        if (this.queryProfile === "nested") global.SelectoCanonicalClient.markNestedDetailRefusal(error, "invalid-selected-raw");
        this.setStatus("Invalid request JSON", "error", error);
        this.showLocalError(error.message, error);
        return;
      }
      const rawRequestText = editor.value;
      const format = this.responseFormat(this.state.responseFormat);
      const filenameValidation = validateDownloadFilename(this.state.responseFilename, format);
      if (filenameValidation.error) {
        const filenameInput = this.root.querySelector("[data-sac-response-filename]");
        filenameInput.setCustomValidity(filenameValidation.error);
        if (filenameInput.reportValidity) filenameInput.reportValidity();
        this.setStatus("Invalid download filename", "error");
        this.showLocalError(filenameValidation.error);
        return;
      }
      const button = this.root.querySelector("[data-sac-run]");
      button.disabled = true;
      button.classList.add("is-running");
      this.root.querySelector("[data-sac-run-label]").textContent = "Running…";
      this.setStatus("Running query", "running");
      const started = performance.now();
      this.queryController?.abort();
      const sequence = this.querySequence = (this.querySequence || 0) + 1;
      const controller = this.queryController = new AbortController();
      const cancel = this.root.querySelector("[data-sac-cancel-query]");
      if (cancel) cancel.hidden = false;
      let response;
      let payload;
      let nestedResult = null;
      try {
        if (this.queryProfile === "nested") {
          if (this.nestedBlocked || !this.nestedState) throw nestedError("Nested state remains blocked. Restore valid state or start a new draft.", global.SelectoCanonicalClient.nestedDetailRefusal(this.nestedInitialError)?.reason || "invalid-nested-state");
          const retained = structuredClone(this.nestedState);
          const context = await this.freshNestedContext(controller.signal);
          if (sequence !== this.querySequence || this.queryProfile !== "nested") return;
          const binding = global.SelectoExplorerClient.nestedDetailBinding(context.features);
          if (Object.keys(binding).some(key => retained.intent.binding[key] !== binding[key])) throw nestedError("Nested publication or revision changed; retain the draft and explicitly start a new one.", "stale-nested-context");
          if (!this.state.rawDirty) global.SelectoExplorerClient.assertNestedDetailIntent(retained.intent, context);
          const selectedContext = global.SelectoCanonicalClient.nestedDetailContext(context.features);
          let parsed;
          try {
            parsed = global.SelectoCanonicalClient.parseNestedDetailRequestText(rawRequestText, {features:context.features,context:selectedContext});
            if (parsed.request.query.timezone !== "UTC") throw new Error("This nested browser mode requires explicit timezone UTC; retain the raw query or reset to the complete draft.");
          } catch (error) { throw global.SelectoCanonicalClient.markNestedDetailRefusal(error, "invalid-selected-raw"); }
          payload = await this.canonicalClient.queryNestedDetailText(context.manifest, rawRequestText,
            {features:context.features,context:selectedContext,signal:controller.signal});
          // The strict selected transport has validated raw numeric tokens first.
          // This mapping uses only the selected column/shape intent, never raw filters as saved UI state.
          const renderIntent = global.SelectoExplorerClient.createNestedDetailIntent(context.features);
          const collection = context.features.collections[0], roots = new Map(context.features.root_fields.map(f=>[f.path,f.id])), children = new Map(collection.fields.map(f=>[f.path,f.id]));
          renderIntent.select = parsed.request.query.select.map(item=>Array.isArray(item)?item.map(path=>children.get(path)):roots.get(item));
          renderIntent.limit = parsed.request.query.limit ?? context.features.defaults.limit;
          renderIntent.offset = parsed.request.query.offset ?? context.features.defaults.offset;
          renderIntent.row_format = parsed.request.query.row_format || "arrays";
          nestedResult = global.SelectoExplorerClient.toNestedDetailExplorerResult(payload, renderIntent, context, {pinDomain: Object.hasOwn(parsed.request, "domain")});
          response = {status:200,statusText:"OK",ok:true};
        } else if (this.remoteMode && (request.format === "selecto.root-predicate-state" || request.format === "selecto.remote-query" && request.format_version === 2)) {
          const context = await this.freshRootContext(controller.signal);
          if (request.format === "selecto.root-predicate-state") {
            const state = global.SelectoExplorerClient.parseRootPredicateState(rawRequestText,context);
            const query = global.SelectoExplorerClient.toRootPredicateQuery(state.intent,context);
            payload = await this.canonicalClient.queryRootPredicate(context.manifest,query,{features:context.features,signal:controller.signal,fingerprint:state.intent.binding.fingerprint});
          } else {
            if (this.rootState) global.SelectoExplorerClient.assertRootPredicateIntent(this.rootState.intent,context);
            payload = await this.canonicalClient.queryText(context.manifest,rawRequestText,{features:context.features,signal:controller.signal});
          }
          response = {status:200,statusText:"OK",ok:true};
        } else if (this.remoteMode) {
          // Snapshot conversion drops version, so capture publication intent before translating it.
          const pin = this.flatRequestPinned(request) || this.pinsDomain("flat");
          if (pin && this.explorerClient && this.explorerMetadata) {
            const descriptor = await this.explorerClient.getDomain(this.explorerMetadata.domain.id);
            if (descriptor.release.fingerprint !== this.manifest.domain.fingerprint || descriptor.release.id !== this.explorerMetadata.domain.publication) throw new Error("Publication changed; retain the request and reload.");
          }
          let query;
          let fingerprint = pin ? this.manifest.domain.fingerprint : undefined;
          let requestId;
          if (request.version === 2 && request.domainId) request = global.SelectoExplorerClient.flatSnapshotToRequest(request);
          if (request.schema === "selecto.spa.query-request/v1") {
            if (!this.explorerMetadata) throw new Error("This host does not advertise Explorer metadata for handoff.");
            query = global.SelectoExplorerClient.toCanonicalQuery(request, this.explorerMetadata);
          } else if (request.format === "selecto.remote-query") {
            global.SelectoCanonicalClient.keys(request, ["format", "format_version", "domain", "query", "request_id"], "request");
            if (request.format_version !== 1) throw new Error("Unsupported remote query version.");
            if (Object.hasOwn(request, "domain")) {
              global.SelectoCanonicalClient.keys(request.domain, ["fingerprint"], "request.domain");
              fingerprint = request.domain.fingerprint;
              if (typeof fingerprint !== "string" || !fingerprint) throw new Error("A supplied domain pin needs a fingerprint.");
            } else {
              if (!this.supportsOptionalDomainPin("flat")) throw new Error("This host requires a domain pin.");
              fingerprint = undefined;
            }
            query = request.query;
            requestId = request.request_id;
          } else {
            query = request;
          }
          payload = await this.canonicalClient.query(this.manifest, query, {fingerprint, pinDomain: fingerprint !== undefined, requestId, signal: controller.signal});
          response = {status: 200, statusText: "OK", ok: true};
        } else {
        const requestPath = format.id === "json"
          ? this.queryPath : pathWithDownloadFilename(this.queryPath, filenameValidation.value);
        response = await this.transportFetch(requestPath, {
          method: "POST",
          credentials: this.credentials,
          headers: {"Content-Type": "application/json", Accept: format.mediaType, ...(this.csrfToken ? {"X-CSRF-Token": this.csrfToken} : {})},
          body: JSON.stringify(request),
          signal: controller.signal,
        });
        if (response.ok && format.id !== "json") {
          const blob = await response.blob();
          const filename = downloadFilename(
            response.headers.get("Content-Disposition"), filenameValidation.value,
          );
          this.downloadResponse(blob, filename);
          payload = {ok: true, data: {
            download: filename, format: format.id, bytes: blob.size,
          }};
        } else {
          const text = await response.text();
          try {
            payload = text ? JSON.parse(text) : null;
          } catch (_error) {
            payload = {ok: false, error: {code: "invalid_response", message: text || "Empty response", details: {}}};
          }
        }
        }
        if (sequence !== this.querySequence) return;
        const elapsed = Math.round(performance.now() - started);
        this.state.response = payload;
        this.nestedResult = nestedResult;
        this.renderResponse(payload);
        this.setStatus(`${response.status} ${response.statusText} · ${elapsed} ms`, response.ok ? "success" : "error");
      } catch (error) {
        if (sequence !== this.querySequence) return;
        this.nestedResult = null;
        this.state.response = error.envelope || {ok: false, error: {code: error.name === "AbortError" ? "cancelled" : error.code || "network_error", message: error.message, details: error.details || {}}};
        this.renderResponse(this.state.response);
        this.setStatus(error.status ? `${error.status} · ${error.code}` : error.message, "error", error);
      } finally {
        if (sequence !== this.querySequence) return;
        button.disabled = this.queryProfile === "nested" && this.nestedBlocked;
        button.classList.remove("is-running");
        this.root.querySelector("[data-sac-run-label]").textContent = "Run query";
        if (cancel) cancel.hidden = true;
      }
    }

    // ---- Aggregates: grouped queries over the publication's explorer profile ----

    async discoverAggregates() {
      const routes = Array.isArray(this.manifest?.routes) ? this.manifest.routes : [];
      const features = routes.find((route) => route.operation_id === "getExplorerFeatures" && route.method === "GET");
      const query = routes.find((route) => route.operation_id === "queryExplorer" && route.method === "POST");
      this.aggregateAdvertised = Boolean(features && query);
      this.aggregateFeatures = null;
      this.aggregateQueryPath = "";
      this.aggregateAvailabilityError = "";
      if (!this.aggregateAdvertised) return;
      const sameOrigin = (path) => typeof path === "string" && path.startsWith(`${this.base}/`) && !path.includes("//") && !path.includes("..");
      if (!sameOrigin(features.path) || !sameOrigin(query.path)) {
        this.aggregateAvailabilityError = "Aggregates unavailable: invalid published routes.";
        return;
      }
      try {
        const document = await this.fetchJSON(features.path);
        if (!usableAggregateFeatures(document)) {
          this.aggregateAvailabilityError = "Aggregates unavailable: invalid or unsupported features.";
          return;
        }
        // Decorate once so every aggregate chooser uses the same field objects.
        const detailFields = new Map(this.fields.map(field => [field.path, field]));
        const joins = this.sourceKind === "description" ? this.descriptionJoins : (this.domain?.joins || {});
        const decorate = (field) => {
          const parts = field.id.split("."), prefix = parts.slice(0, -1).join(".");
          const fallback = detailFields.get(field.id)?.leafLabel || humanize(parts.at(-1));
          let leafLabel = field.label || fallback;
          if (leafLabel === field.id) leafLabel = fallback;
          else if (prefix) {
            for (const start of [`${relationshipLabel(prefix, joins)}: `, `${humanize(prefix)}: `, `${prefix}.`]) {
              if (leafLabel.startsWith(start)) { leafLabel = leafLabel.slice(start.length); break; }
            }
          }
          return {...field, ...fieldSection(field.id, leafLabel, joins)};
        };
        const targets = this.aggregateTargets(document);
        const invalidLabel = field => field.label != null && typeof field.label !== "string";
        if (document.fields.some(invalidLabel) || targets.some(target => invalidLabel(target) || target.fields.some(invalidLabel))) {
          this.aggregateAvailabilityError = "Aggregates unavailable: invalid or unsupported features.";
          return;
        }
        const retargets = targets.map(target => ({...target, fields: target.fields.map(decorate)}));
        this.aggregateFeatures = {...document, fields: document.fields.map(decorate), retargets};
        this.aggregateQueryPath = query.path;
      } catch (_error) {
        this.aggregateAvailabilityError = "Aggregates unavailable: features could not be fetched.";
      }
    }

    newAggregateState() {
      const limits = this.aggregateFeatures.limits || {};
      return {filters: [], groupBy: [], aggregates: [{fn: "count", field: "", alias: "count"}], grouping: "none", sets: [],
        limit: Math.min(100, limits.max_limit || 100), offset: 0, orders: []};
    }

    validateAggregateCapabilities(query) {
      for (const key of ["as_of", "retarget", "pivot", "subtotal_position"]) {
        if (Object.hasOwn(query, key) && this.aggregateFeatures?.supports?.[key] !== true) throw new Error(`This publication does not publish ${key}.`);
      }
    }

    aggregateTargets(features = this.aggregateFeatures) {
      if (features?.supports?.retarget !== true) return [];
      return (Array.isArray(features.retargets) ? features.retargets : []).filter(target =>
        isPlainObject(target) && typeof target.path === "string" && target.path && Array.isArray(target.fields)
        && target.fields.every(field => isPlainObject(field) && typeof field.id === "string" && typeof field.path === "string"));
    }

    aggregateFields(target = this.aggregateState?.retarget) {
      return target ? this.aggregateTargets().find(entry => entry.path === target)?.fields || [] : this.aggregateFeatures.fields;
    }

    aggregateRowsLabels(target) {
      let sources;
      if (target) {
        let relation = this.domain?.source, association;
        for (const part of target.path.split(".")) {
          association = relation?.associations?.[part];
          relation = this.domain?.schemas?.[associationTarget(association)];
        }
        sources = [target, this.domain?.retarget?.targets?.[target.path], association, relation];
      } else {
        sources = [this.domain, this.aggregateFeatures, this.aggregateFeatures?.domain];
      }
      const text = values => values.find(value => typeof value === "string" && value.trim())?.trim();
      const plural = text(sources.flatMap(source => [source?.plural, source?.label_plural]));
      const label = plural || text(sources.flatMap(source => [source?.label, source?.name]))
        || (target ? target.path : "This domain's records");
      const singular = text(sources.flatMap(source => [source?.singular, source?.label_singular]));
      return {label, option: singular ? `${label} (each ${singular})` : label};
    }

    aggregateCanSort() {
      const state = this.aggregateState;
      return !!state.groupBy.length && (state.grouping === "none" || this.aggregateFeatures.supports.subtotal_position === true && ["before", "after"].includes(state.subtotal_position));
    }

    changeAggregateTarget(value) {
      if (value && !this.aggregateTargets().some(target => target.path === value)) return;
      this.aggregateChanged(state => {
        if (value) state.retarget = value; else delete state.retarget;
        const fields = new Set(this.aggregateGroupFields().map(field => field.id));
        state.groupEntries = (state.groupEntries || []).filter(entry => fields.has(entry.field));
        state.groupBy = state.groupBy.filter(id => fields.has(id) || state.groupEntries.some(entry => entry.alias === id));
        state.groupSelections = state.groupSelections?.filter(entry => state.groupBy.includes(entry.id));
        delete state.selectGroupOrder; delete state.selectionLayout; delete state.importedSets;
        state.aggregates = state.aggregates.filter(measure => {
          try {this.aggregateImportedSelection({aggregate:measure.fn, ...(measure.field ? {field:measure.field} : {}), alias:aggregateAlias(measure), ...measure.retained}); return true;}
          catch (_) {return false;}
        });
        state.sets = [];
        if (!state.groupBy.length) {state.grouping = "none"; delete state.subtotal_position;}
        if (state.pivot && !state.groupBy.includes(state.pivot.column)) delete state.pivot;
        delete state.pivotChoices; delete state.pivotInputError;
        this.pruneAggregateReferences(state);
      });
      this.announceChooser(`Rows of changed. Groups and measures unavailable for this target were removed. Filters still apply to ${this.aggregateRowsLabels().label}.`);
    }

    aggregatePivotField(state = this.aggregateState) {
      const column = state.pivot?.column, entry = state.groupEntries?.find(entry => entry.alias === column);
      if (entry) return {type:"string"}; // Formats and buckets publish their resulting labels.
      return this.aggregateFields(state.retarget).find(field => field.id === column);
    }

    aggregateMeasureIds(state = this.aggregateState) {
      return state.aggregates.flatMap(a => {
        const alias = aggregateAlias(a);
        return a.fn === "bucket_count" ? (a.retained?.buckets?.ranges || []).map((_, i) => `${alias}__bucket_${i + 1}`) : [alias];
      });
    }

    pruneAggregateReferences(state) {
      const sortable = new Set(this.aggregateSortFields().map(field => field.path));
      // A duplicate alias can outlive its original measure during an edit.
      // A remaining column with the same name must not inherit its references.
      const lostOwner = (reference, id) => {
        const owner = this.aggregateAliasOwners?.get(reference);
        return owner && owner.id === id && !state.aggregates.includes(owner.item);
      };
      state.orders = (state.orders || []).filter(order => sortable.has(order.field) && !lostOwner(order, order.field));
      const top = state.pivot?.top;
      if (top && (lostOwner(top, top.measure) || !this.aggregateMeasureIds(state).includes(top.measure))) {
        // Choosing a replacement changes the ranking. Keep Run blocked until the user selects it.
        top.measure = "";
        this.aggregateAliasOwners?.delete(top);
      }
    }

    aggregatePivotValueValid(value, type) {
      if (value === null) return true;
      if (typeof value === "object" || value === undefined || String(value).length > 1000) return false;
      if (type === "integer") return Number.isSafeInteger(value) && String(Math.abs(value)).length <= 15;
      if (type === "decimal") return typeof value === "number" ? Number.isFinite(value) : typeof value === "string" && /^-?[0-9]{1,30}(\.[0-9]{1,30})?$/.test(value);
      if (type === "boolean") return typeof value === "boolean";
      if (typeof value !== "string") return false;
      if (["date", "naive_datetime", "utc_datetime"].includes(type)) {
        if (type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(value)
          || type === "naive_datetime" && !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d{1,9})?$/.test(value)
          || type === "utc_datetime" && !/T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return false;
        try {global.SelectoCanonicalClient.assertAsOf(value.replace(" ", "T"));} catch (_) {return false;}
      }
      return true;
    }

    aggregatePivotValueKey(value, type) {
      if (value === null) return "null";
      if (type === "decimal" || type === "integer") {
        // Compare numeric keys without losing precision from imported decimal strings.
        const [mantissa, exponent = "0"] = String(value).toLowerCase().split("e");
        const [integer, fraction = ""] = mantissa.split(".");
        const digits = (integer.replace(/^-/, "") + fraction).replace(/^0+/, "");
        if (!digits) return "0";
        const significant = digits.replace(/0+$/, ""), power = Number(exponent) - fraction.length + digits.length - significant.length;
        return `${integer.startsWith("-") ? "-" : ""}${significant}e${power}`;
      }
      if ((type === "naive_datetime" || type === "utc_datetime") && typeof value === "string") {
        // Normalize the offset at whole-second precision. Date alone drops sub-millisecond digits.
        const fraction = value.match(/\.(\d+)/)?.[1].replace(/0+$/, "") || "";
        const seconds = value.replace(/\.\d+/, "").replace(" ", "T");
        if (type === "naive_datetime") return JSON.stringify([seconds, fraction]);
        const instant = Date.parse(seconds);
        if (Number.isFinite(instant)) return JSON.stringify([instant, fraction]);
      }
      return JSON.stringify(value);
    }

    aggregatePivotErrors(query, state = this.aggregateState) {
      const errors = [], pivot = query.pivot, max = this.aggregateFeatures.limits?.max_buckets ?? 20;
      if (this.aggregateFeatures.supports.pivot !== true) return ["Pivot is not published."];
      if (!isPlainObject(pivot) || onlyKeys(pivot, ["column", "values", "top", "other", "totals", "value_order"]).length) return ["Unsupported pivot properties."];
      if (state.groupBy.length < 2 || !state.aggregates.length) errors.push("Pivot needs at least two groups and one measure.");
      if (typeof pivot.column !== "string" || !state.groupBy.includes(pivot.column)) errors.push("Choose a selected group as the pivot column.");
      if (query.complete === true || query.export?.shape === "grid") errors.push("Pivot cannot use complete grids or grid exports.");
      if ((state.orders || []).some(order => order.field === pivot.column)) errors.push("Sorting cannot name the pivot column.");
      if (Object.hasOwn(pivot, "values") && Object.hasOwn(pivot, "top")) errors.push("Pivot values and top-N are mutually exclusive.");
      for (const flag of ["other", "totals"]) if (Object.hasOwn(pivot, flag) && typeof pivot[flag] !== "boolean") errors.push(`Pivot ${flag} must be a Boolean.`);
      if (pivot.other === true && !Object.hasOwn(pivot, "values") && !Object.hasOwn(pivot, "top")) errors.push("Other requires chosen values or top-N.");
      const type = this.aggregatePivotField(state)?.type;
      for (const key of ["values", "value_order"]) if (Object.hasOwn(pivot, key)) {
        const values = pivot[key], bound = key === "values" ? max : 500;
        if (!Array.isArray(values) || !values.length || values.length > bound
          || values.some(value => !this.aggregatePivotValueValid(value, type))
          || new Set(values.map(value => this.aggregatePivotValueKey(value, type))).size !== values.length) errors.push(`Pivot ${key} needs distinct typed values (1 to ${bound}).`);
      }
      if (Array.isArray(pivot.values) && pivot.values.length + (pivot.other === true ? 1 : 0) > max) errors.push(`Pivot values including Other exceed ${max} columns per measure.`);
      if (Object.hasOwn(pivot, "top")) {
        const top = pivot.top;
        if (!isPlainObject(top) || onlyKeys(top, ["limit", "measure", "order"]).length
          || !Number.isSafeInteger(top.limit) || top.limit < 1 || top.limit > max
          || typeof top.measure !== "string" || !this.aggregateMeasureIds(state).includes(top.measure)
          || Object.hasOwn(top, "order") && !["rank", "natural"].includes(top.order)) errors.push(`Top-N needs a limit from 1 to ${max}, a selected measure and rank or natural order.`);
      }
      return errors;
    }

    renderAggregatePivot(page, selector, input) {
      const state = this.aggregateState, pivot = state.pivot;
      const section = element("div", "sac-pivot"); section.dataset.sacAggregatePivot = "";
      section.append(element("h3", "sac-label", "Pivot"));
      if (state.groupBy.length < 2 || !state.aggregates.length) section.append(element("p", "sac-help", "Pivot needs at least two groups and one measure."));
      const groups = this.aggregateSelectedGroupFields();
      section.append(selector("Pivot column", "pivot-column", [{value:"", label:"No pivot"}, ...state.groupBy.map(id => ({value:id,label:groups.find(f => f.id === id)?.label || id}))], pivot?.column || ""));
      const check = (label, name, checked, index) => {
        const wrapper = element("label", "sac-check"), node = element("input", "");
        node.type = "checkbox"; node.checked = checked; node.dataset.sacAggregateControl = name;
        if (index !== undefined) node.dataset.index = String(index);
        wrapper.append(node, element("span", "", label)); return wrapper;
      };
      if (pivot) {
        const mode = Object.hasOwn(pivot, "values") ? "values" : Object.hasOwn(pivot, "top") ? "top" : "discover";
        section.append(selector("Pivot values", "pivot-mode", [{value:"discover",label:"Discover values"},{value:"values",label:"Choose values"},{value:"top",label:"Top-N values"}], mode));
        if (mode === "values") {
          const choices = this.aggregatePivotChoices();
          const list = element("div", "sac-segment-options");
          choices.forEach((value, index) => list.append(check(value === null ? "(empty)" : JSON.stringify(value), "pivot-value", (pivot.values || []).some(v => this.aggregatePivotValueKey(v, this.aggregatePivotField()?.type) === this.aggregatePivotValueKey(value, this.aggregatePivotField()?.type)), index)));
          section.append(list);
          const valueInput = input("Add pivot value", "pivot-value-input", state.pivotInput || "", "text");
          const add = element("button", "sac-text-button", "Add value"); add.type = "button"; add.dataset.sacAggregateAction = "pivot-add-value";
          section.append(valueInput, add, element("p", "sac-help", "Enter one typed value, then press Enter or Add value. Use (empty) above for null. Chosen values keep their selection order."));
        } else if (mode === "top") {
          const ranks = this.aggregateMeasureIds().map(id => ({value:id,label:id}));
          if (!pivot.top.measure) ranks.unshift({value:"", label:"Choose a measure"});
          section.append(input("Top-N limit", "pivot-top-limit", pivot.top.limit, "number"), selector("Rank by measure", "pivot-top-measure", ranks, pivot.top.measure),
            selector("Value order", "pivot-top-order", [{value:"rank",label:"Rank"},{value:"natural",label:"Natural"}], pivot.top.order || "rank"));
        }
        section.append(check("Other", "pivot-other", pivot.other === true), check("Totals", "pivot-totals", pivot.totals !== false));
        if (pivot.value_order) section.append(element("p", "sac-help", "Imported value order kept in request JSON."));
      }
      page.append(section);
    }

    aggregatePivotChoices() {
      const state = this.aggregateState, type = this.aggregatePivotField()?.type;
      const choices = [...(state.pivot?.values || []), ...(state.pivotChoices || []), ...(this.aggregatePivotField()?.value_order || []), null];
      const seen = new Set();
      return choices.filter(value => {const key = this.aggregatePivotValueKey(value, type); if (seen.has(key)) return false; seen.add(key); return true;});
    }

    addAggregatePivotValue() {
      const state = this.aggregateState;
      if (!Array.isArray(state.pivot?.values)) return;
      const type = this.aggregatePivotField()?.type, text = state.pivotInput || "";
      let value = text;
      if (type === "integer") value = /^-?[0-9]+$/.test(text) ? Number(text) : undefined;
      else if (type === "decimal") value = text; // Decimal wire strings preserve precision.
      else if (type === "boolean") value = text === "true" ? true : text === "false" ? false : undefined;
      if (!this.aggregatePivotValueValid(value, type)) {
        state.pivotInputError = `Enter a valid ${type || "string"} pivot value.`; this.syncAggregateRequest(); return;
      }
      this.aggregateChanged(state => {
        const key = this.aggregatePivotValueKey(value, type);
        if (!state.pivot.values.some(v => this.aggregatePivotValueKey(v, type) === key)) state.pivot.values.push(value);
        state.pivotInput = ""; delete state.pivotInputError;
      });
      this.root.querySelector('[data-sac-aggregate-control="pivot-value-input"]')?.focus?.();
      this.announceChooser("Added pivot value.");
    }

    aggregatePivotControl(target) {
      const name = target.dataset.sacAggregateControl, state = this.aggregateState;
      if (name === "pivot-value-input") {state.pivotInput = target.value; delete state.pivotInputError; return this.syncAggregateRequest();}
      if (name === "pivot-top-limit") {
        if (!state.pivot?.top) return;
        state.pivot.top.limit = target.value === "" ? "" : Number(target.value);
        this.cancelQuery(); this.state.response = null; this.clearQueryResult(); return this.syncAggregateRequest();
      }
      const choices = this.aggregatePivotChoices();
      this.aggregateChanged(state => {
        delete state.pivotInputError;
        if (name === "pivot-column") {
          if (state.pivot?.column === target.value) return;
          delete state.pivotChoices;
          delete state.pivotInput;
          if (!target.value) {delete state.pivot; return;}
          const pivot = state.pivot ??= {};
          pivot.column = target.value;
          delete pivot.value_order;
          if (Array.isArray(pivot.values)) pivot.values = [];
        } else if (!state.pivot) return;
        else if (name === "pivot-mode") {
          state.pivotChoices = choices;
          delete state.pivot.values; delete state.pivot.top;
          if (target.value === "values") state.pivot.values = [];
          else if (target.value === "top") state.pivot.top = {limit:Math.min(5, this.aggregateFeatures.limits?.max_buckets ?? 20),measure:this.aggregateMeasureIds()[0] || "",order:"rank"};
        } else if (name === "pivot-value") {
          const value = choices[Number(target.dataset.index)], type = this.aggregatePivotField()?.type;
          state.pivotChoices = choices;
          state.pivot.values = target.checked ? [...state.pivot.values, value] : state.pivot.values.filter(v => this.aggregatePivotValueKey(v, type) !== this.aggregatePivotValueKey(value, type));
        } else if (name === "pivot-top-measure") {
          this.aggregateAliasOwners?.delete(state.pivot.top);
          state.pivot.top.measure = target.value;
        } else if (name === "pivot-top-order") state.pivot.top.order = target.value;
        else if (name === "pivot-other") state.pivot.other = target.checked;
        else if (name === "pivot-totals") state.pivot.totals = target.checked;
      });
    }

    aggregateGroupFields(target = this.aggregateState?.retarget) {
      return this.aggregateFields(target).filter((field) => field.groupable && !field.collection);
    }

    aggregateMeasureFields(fn, target = this.aggregateState?.retarget) {
      return this.aggregateFields(target).filter((field) => !field.collection && Array.isArray(field.aggregates) && field.aggregates.includes(fn));
    }

    aggregateFunctions() {
      const offered = new Set(["count"]);
      this.aggregateFields().forEach((field) => (field.aggregates || []).forEach((fn) => offered.add(fn)));
      offered.delete("bucket_count");
      return AGGREGATE_FUNCTIONS.filter((fn) => offered.has(fn));
    }

    aggregateGroupingModes() {
      const supports = this.aggregateFeatures.supports || {};
      return [{value: "none", label: "No subtotals"},
        ...(supports.rollup ? [{value: "rollup", label: "Rollup: subtotals down the group order"}] : []),
        ...(supports.cube ? [{value: "cube", label: "Cube: subtotals for every combination"}] : []),
        ...(supports.grouping_sets ? [{value: "sets", label: "Grouping sets: choose the combinations"}] : [])];
    }

    // The explorer-query envelope for the current aggregate draft, or the reasons it cannot be sent.
    buildAggregateRequest() {
      const state = this.aggregateState, features = this.aggregateFeatures, limits = features.limits || {};
      const errors = [], cardErrors = {data: [], constrain: [], page: []};
      const invalid = (card, message) => { errors.push(message); cardErrors[card].push(message); };
      const groupable = new Map(this.aggregateSelectedGroupFields().map((field) => [field.id, field]));
      const groups = state.groupBy.filter((id) => groupable.has(id));
      if (groups.length !== state.groupBy.length) invalid("data", "Choose groups published for this target.");
      if (new Set(groups).size !== groups.length) invalid("data", "A field can be grouped only once.");
      if (limits.max_group_by && groups.length > limits.max_group_by) invalid("data", `At most ${limits.max_group_by} groups are allowed.`);
      const aliases = new Set(groups);
      const selectedGroups = state.selectGroupOrder ? [...state.selectGroupOrder.filter(id => groups.includes(id)), ...groups.filter(id => !state.selectGroupOrder.includes(id))] : groups;
      const groupSelect = selectedGroups.map(id => state.groupSelections?.find(entry => entry.id === id)?.selection || id);
      const select = groupSelect.slice();
      state.aggregates.forEach((aggregate, index) => {
        const label = `Aggregate ${index + 1}`;
        const alias = aggregateAlias(aggregate);
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)) invalid("data", `${label} needs a name of letters, digits and underscores.`);
        const columnIds = aggregate.fn === "bucket_count" ? (aggregate.retained?.buckets?.ranges || []).map((_, i) => `${alias}__bucket_${i + 1}`) : [alias];
        columnIds.forEach(id => {if (aliases.has(id)) invalid("data", `${label} repeats the name ${id}.`); aliases.add(id);});
        if (!this.aggregateFunctions().includes(aggregate.fn) && !(aggregate.fn === "bucket_count" && aggregate.retained?.buckets)) invalid("data", `${label} function is not published.`);
        if (aggregate.fn !== "count" && !aggregate.field) invalid("data", `${label} needs a field.`);
        if (aggregate.field && aggregate.fn !== "bucket_count" && !this.aggregateMeasureFields(aggregate.fn).some((field) => field.id === aggregate.field)) {
          invalid("data", `${label}: ${aggregate.fn} is not offered for ${aggregate.field}.`);
        }
        const selection = {aggregate: aggregate.fn, ...(aggregate.field ? {field: aggregate.field} : {}), alias, ...structuredClone(aggregate.retained || {})};
        if (aggregate.retained) {try { this.aggregateImportedSelection(selection); } catch (error) { invalid("data", error.message); }}
        select.push(selection);
      });
      if (!state.aggregates.length && !groups.length) invalid("data", "Add at least one aggregate.");
      if (limits.max_aggregates && state.aggregates.length > limits.max_aggregates) invalid("data", `At most ${limits.max_aggregates} aggregates are allowed.`);
      const query = {...structuredClone(state.retainedQuery || {}), select};
      if (state.retarget) {
        if (!this.aggregateTargets().some(target => target.path === state.retarget)) invalid("data", "Retarget is not published.");
        query.retarget = state.retarget;
      }
      if (state.selectionLayout) {
        const measures = select.slice(groups.length), groupColumns = groupSelect.slice();
        query.select = state.selectionLayout.map(kind => kind === "group" ? groupColumns.shift() : measures.shift()).filter(item => item !== undefined);
        query.select.push(...groupColumns, ...measures);
      }
      if (state.filters?.length || state.filtersPresent) {
        const fields = new Map(this.queryFilterFields("aggregate").map(f => [f.path, f]));
        query.filters = state.filters.map(filter => {
          if (filter.retained) return structuredClone(filter.retained);
          if (filter.imported && filter.op === filter.imported.op && filter.value === filter.imported.value && filter.end === filter.imported.end) return structuredClone(filter.imported.wire);
          const field = fields.get(filter.field);
          if (!field || !this.queryFilterOperators(field, "aggregate").includes(filter.op)) {invalid("constrain", `Filter unavailable for ${filter.field}.`); return {field:filter.field,op:filter.op};}
          const leaf = {field:filter.field, op:filter.op};
          if (!["is_null", "not_null"].includes(filter.op)) leaf.value = ["in", "not_in"].includes(filter.op) ? String(filter.value).split(",").map(v=>v.trim()).filter(Boolean) : field.type === "boolean" ? String(filter.value) === "true" : filter.value;
          if (filter.op === "between") leaf.end = filter.end;
          if (filter.imported) {
            if (field.type === "integer") for (const key of ["value", "end"]) {
              const number = value => typeof value === "string" && /^-?[0-9]+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : value;
              if (Object.hasOwn(leaf, key)) leaf[key] = Array.isArray(leaf[key]) ? leaf[key].map(number) : number(leaf[key]);
            }
            try { this.aggregateImportedFilter(leaf); } catch (error) { invalid("constrain", error.message); }
          }
          if (filter.op === "on") {try {leaf.value = global.SelectoCanonicalClient.assertPeriodOn(filter.value, field.type);} catch (error) {invalid("constrain", error.message);}}
          return leaf;
        });
      }
      try { this.applyAsOf(query, state.asOf, "aggregate"); } catch (error) { invalid("constrain", error.message); }
      if (groups.length) query.group_by = groups.map(id => state.groupEntries?.find(entry => entry.alias === id) || id);
      if (!this.aggregateGroupingModes().some(mode => mode.value === state.grouping)) invalid("page", "Subtotal mode is not published.");
      if (state.grouping !== "none") {
        if (!groups.length) invalid("page", "Subtotals need at least one group.");
        else if (state.grouping === "rollup") query.rollup = true;
        else if (state.grouping === "cube") query.cube = true;
        else {
          const sets = aggregateSetChoices(groups.length).filter((set) => state.sets.includes(set.join(",")));
          const used = new Set(sets.flat());
          if (!sets.length) invalid("page", "Choose at least one grouping set.");
          else if (used.size !== groups.length) invalid("page", "Every group must appear in a chosen grouping set.");
          const imported = state.importedSets;
          query.grouping_sets = imported && JSON.stringify(imported.keys) === JSON.stringify(state.sets)
            && JSON.stringify(imported.groups) === JSON.stringify(groups) ? structuredClone(imported.wire) : sets;
        }
      }
      if (state.subtotal_position !== undefined) {
        if (features.supports.subtotal_position !== true || !["before", "after"].includes(state.subtotal_position) || state.grouping === "none") invalid("page", "Subtotal placement requires a published placement and subtotal mode.");
        query.subtotal_position = state.subtotal_position;
      }
      if (state.pivot !== undefined) {
        query.pivot = structuredClone(state.pivot);
        this.aggregatePivotErrors(query, state).forEach(message => invalid("page", message));
      }
      if (state.pivotInputError) invalid("page", state.pivotInputError);
      const orders = state.orders || [];
      if (orders.length || state.ordersPresent) {
        const sortable = new Set(this.aggregateSortFields().map(field => field.path));
        if (orders.length && !this.aggregateCanSort()) invalid("page", "Sorting requires groups and no subtotals, or explicit subtotal placement.");
        if (limits.max_orders !== undefined && orders.length > limits.max_orders) invalid("page", `At most ${limits.max_orders} sort rows are allowed.`);
        orders.forEach(order => { if (!sortable.has(order.field) || !["asc", "desc"].includes(order.direction)) invalid("page", "Choose an available sort field and direction."); });
        query.order_by = orders.map(({field, direction}) => ({field, direction}));
      }
      const limit = Number(state.limit), offset = Number(state.offset);
      if (!Number.isInteger(limit) || limit < (state.importedPage ? 0 : 1) || (limits.max_limit && limit > limits.max_limit)) invalid("page", `Limit must be 1 to ${limits.max_limit || "the host maximum"}.`);
      if (!Number.isInteger(offset) || offset < 0 || (limits.max_offset !== undefined && offset > limits.max_offset)) invalid("page", "Offset is out of range.");
      if (groups.length || state.importedPage) {
        if (!state.importedPage || state.importedPage.limit || limit !== state.importedPage.initialLimit) query.limit = limit;
        if (offset) query.offset = offset;
      }
      if (state.retainedQuery) {
        try { this.aggregateImportedOptions(query, state); } catch (error) { invalid("page", error.message); }
      }
      return {errors, cardErrors, request: {format: "selecto.explorer-query", format_version: 1,
        ...(this.pinsDomain("aggregate") ? {domain: {fingerprint: features.domain.fingerprint}, features: {revision: features.revision}} : {}), ...(state.requestId !== undefined ? {request_id:state.requestId} : {}), query}};
    }

    syncAggregateRequest() {
      const model = this.buildAggregateRequest();
      const editor = this.root.querySelector("[data-sac-request]");
      if (editor) { editor.readOnly = false; editor.value = JSON.stringify(model.request, null, 2); }
      this.state.rawDirty = false;
      const edited = this.root.querySelector("[data-sac-edited]"); if (edited) edited.hidden = true;
      const run = this.root.querySelector("[data-sac-run]"); if (run) run.disabled = model.errors.length > 0;
      this.renderAggregateErrors(model);
      this.setImportMessage("", "");
      this.updateCurl();
      return model;
    }

    aggregateChanged(mutator) {
      const active = global.document?.activeElement;
      const attributes = active ? {...active.dataset} : null;
      const filterId = active?.closest?.("[data-filter-id]")?.dataset.filterId;
      const orderId = active?.closest?.("[data-order-id]")?.dataset.orderId;
      mutator(this.aggregateState);
      this.cancelQuery(); this.state.response = null; this.clearQueryResult();
      this.renderAggregateBuilder();
      this.syncAggregateRequest();
      if (attributes) {
        const key = Object.keys(attributes).find(key => key.startsWith("sac"));
        const attr = key?.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
        const replacement = attr && [...this.root.querySelectorAll(`[data-${attr}]`)].find(node =>
          Object.entries(attributes).every(([key, value]) => node.dataset[key] === value)
          && (!filterId || node.closest("[data-filter-id]")?.dataset.filterId === filterId)
          && (!orderId || node.closest("[data-order-id]")?.dataset.orderId === orderId));
        if (replacement && !replacement.disabled) replacement.focus?.();
        else if (key === "sacAddGroup") this.root.querySelector("[data-sac-group-search]")?.focus?.();
        else if (key === "sacRemoveFilter") this.root.querySelector("[data-sac-filter-search]")?.focus?.();
        else if (key === "sacRemoveOrder") this.root.querySelector("[data-sac-add-order]")?.focus?.();
      }
    }

    renderAggregateErrors(model = this.buildAggregateRequest()) {
      for (const [card, errors] of Object.entries(model.cardErrors)) {
        const target = this.root.querySelector(`[data-sac-aggregate-errors="${card}"]`);
        if (target) { target.textContent = errors.join(" "); target.hidden = !errors.length; }
      }
    }

    aggregateSortFields() {
      if (!this.aggregateState.groupBy.length) return [];
      return [
        ...this.aggregateSelectedGroupFields().filter(f => f.sortable && this.aggregateState.groupBy.includes(f.id) && f.id !== this.aggregateState.pivot?.column).map(f => ({...f, path: f.id})),
        ...this.aggregateState.aggregates.flatMap(a => {
          const alias = aggregateAlias(a);
          if (!alias) return [];
          return a.fn === "bucket_count"
            ? (a.retained?.buckets?.ranges || []).map((range, i) => ({path:`${alias}__bucket_${i + 1}`, label:`${alias}: ${range.label}`}))
            : [{path: alias, label: alias}];
        }),
      ];
    }

    aggregateMeasureLabel(aggregate) {
      const field = this.aggregateFields().find(f => f.id === aggregate.field);
      const label = aggregate.fn === "avg" ? "Average" : AGGREGATE_LABELS[aggregate.fn] || humanize(aggregate.fn);
      return `${label} of ${field?.label || aggregate.field || "rows"}`;
    }

    renderAggregateBuilder() {
      const target = this.root.querySelector("[data-sac-aggregate-data]");
      if (!target || !this.aggregateFeatures || !this.aggregateState) return;
      const state = this.aggregateState;
      const targetSlot = this.root.querySelector("[data-sac-aggregate-target]");
      this.renderQuerySections();
      this.root.querySelector("[data-sac-run-label]").textContent = "Run query";
      const button = (text, action, index, label) => {
        const node = element("button", "sac-text-button", text); node.type = "button";
        node.dataset.sacAggregateAction = action; if (index !== undefined) node.dataset.index = String(index);
        if (label) node.setAttribute("aria-label", label);
        return node;
      };
      const selector = (label, name, values, selected) => {
        const wrapper = element("label", "", label), select = element("select", "");
        select.setAttribute("aria-label", label); select.dataset.sacAggregateControl = name;
        appendOptions(select, values, selected); wrapper.append(select); return wrapper;
      };
      const input = (label, name, value, type, index) => {
        const wrapper = element("label", "", label), node = element("input", "");
        node.type = type; node.value = String(value); node.setAttribute("aria-label", label);
        if (name === "limit" && state.importedPage && !state.importedPage.limit) {node.value = ""; node.placeholder = "Host default";}
        node.dataset.sacAggregateControl = name; if (index !== undefined) node.dataset.index = String(index);
        if (type === "number") {node.min = name === "limit" && !state.importedPage ? "1" : "0"; const max = this.aggregateFeatures.limits?.[`max_${name}`]; if (max !== undefined) node.max = String(max);}
        wrapper.append(node); return wrapper;
      };
      if (targetSlot) {
        targetSlot.replaceChildren(); targetSlot.hidden = this.aggregateFeatures.supports.retarget !== true;
        if (!targetSlot.hidden) {
          const rows = this.aggregateRowsLabels();
          const control = selector("Rows of", "retarget", [{value:"",label:rows.option},
            ...this.aggregateTargets().map(target => ({value:target.path,label:this.aggregateRowsLabels(target).option}))], state.retarget || "");
          control.className = "sac-label";
          const help = element("small", "sac-help", `Which records each row counts. Filters still apply to ${rows.label}.`);
          targetSlot.append(control, help);
        }
      }
      const labelOf = new Map(this.aggregateSelectedGroupFields().map(field => [field.id, field.label]));
      for (const kind of ["group", "measure"]) {
        const container = this.root.querySelector(`[data-sac-${kind}-chips]`); container.replaceChildren();
        const items = kind === "group" ? state.groupBy : state.aggregates;
        if (!items.length) container.append(element("p", "sac-muted", kind === "group" ? "No groups; measures summarise all rows." : "Choose at least one measure."));
        const fieldsOf = items.map(item => kind === "group" ? this.aggregateSelectedGroupFields().find(f => f.id === item) || {id:item,label:item} : {path:item.field || "rows",label:this.aggregateMeasureLabel(item),type:item.fn});
        const tones = pickTones(fieldsOf.map(field => field.path || field.id));
        items.forEach((item, index) => {
          const field = fieldsOf[index];
          const {row, copy, actions} = this.selectedFieldChip(field, tones);
          row.dataset.aggregateChip = kind;
          if (kind === "measure" && item.retained?.ignore_nulls) copy.append(element("small", "sac-field-config-summary", `Nulls: ${item.retained.ignore_nulls}`));
          if (kind === "measure" && item.retained?.buckets) copy.append(element("small", "sac-field-config-summary", `Buckets: ${item.retained.buckets.kind} (kept in JSON)`));
          if (kind === "measure") copy.append(input(`Name for ${field.label}`, "aggregate-alias", item.alias, "text", index));
          for (const [action, text, label] of [["up", "↑", "Move up"], ["down", "↓", "Move down"], ["remove", "×", "Remove"]]) {
            const node = button(text, `${kind === "group" ? "group" : "aggregate"}-${action}`, index, `${label} ${field.label}`);
            node.disabled = action === "up" && index === 0 || action === "down" && index === items.length - 1;
            actions.append(node);
          }
          container.append(row);
        });
      }
      let settings = target.querySelector("[data-sac-aggregate-kept-settings]");
      if (!settings) { settings = element("p", "sac-help"); settings.dataset.sacAggregateKeptSettings = ""; target.append(settings); }
      const keptData = [];
      if (state.retainedQuery?.row_format) keptData.push(`Row shape: ${state.retainedQuery.row_format}`);
      if (state.requestId !== undefined) keptData.push(`Request ID: ${state.requestId}`);
      settings.textContent = keptData.length ? `${keptData.join(" · ")} (kept from imported JSON).` : "";
      settings.hidden = !settings.textContent;
      this.renderAvailableFields("group", this.aggregateGroupFields());
      this.renderAggregateMeasureList();
      const filters = this.root.querySelector("[data-sac-filters]");
      this.renderFilters(filters, (state.filters || []).filter(filter => !filter.retained), "aggregate");
      (state.filters || []).filter(filter => filter.retained).forEach(filter => {
        const row = element("article", "sac-filter-row"); row.dataset.filterId = filter.id; row.dataset.filterProfile = "aggregate";
        const remove = element("button", "sac-icon-button", "×"); remove.type = "button"; remove.dataset.sacRemoveFilter = filter.id;
        remove.setAttribute("aria-label", "Remove imported filter");
        row.append(element("p", "sac-help", "Imported filter settings kept in request JSON."), remove); filters.append(row);
      });
      if (state.retainedQuery?.segments?.length) filters.append(element("p", "sac-help", `Segments: ${state.retainedQuery.segments.join(", ")} (kept from imported JSON).`));
      if (state.retainedQuery?.parameters && Object.keys(state.retainedQuery.parameters).length) filters.append(element("p", "sac-help", "Imported parameters kept in request JSON."));
      this.renderAsOf(this.root.querySelector("[data-sac-as-of-slot]"), "aggregate");
      this.renderFilterFieldList();
      const page = this.root.querySelector("[data-sac-aggregate-page]"); page.replaceChildren();
      page.append(selector("Subtotal rows", "grouping", this.aggregateGroupingModes(), state.grouping));
      if (this.aggregateFeatures.supports.subtotal_position === true && state.grouping !== "none") page.append(selector("Subtotals", "subtotal-position", [
        {value:"",label:"Host default placement"}, {value:"before",label:"Before their rows"}, {value:"after",label:"After their rows"}
      ], state.subtotal_position || ""));
      if (this.aggregateFeatures.supports.pivot === true) this.renderAggregatePivot(page, selector, input);
      for (const [key, label] of [["timezone", "Timezone"], ["count", "Count mode"], ["complete", "Complete grid"]]) {
        if (Object.hasOwn(state.retainedQuery || {}, key)) page.append(element("p", "sac-help", `${label}: ${state.retainedQuery[key]} (kept from imported JSON).`));
      }
      if (Object.hasOwn(state.retainedQuery || {}, "export")) page.append(element("p", "sac-help", state.retainedQuery.export
        ? `Export: all rows, ${state.retainedQuery.export.shape || "rows"} shape (kept from imported JSON).` : "Export: none (kept from imported JSON)."));
      if (state.grouping === "sets" && state.groupBy.length) {
        const list = element("div", "sac-segment-options");
        aggregateSetChoices(state.groupBy.length).forEach(set => {
          const key = set.join(","), wrapper = element("label", "sac-check"), box = element("input", "");
          box.type = "checkbox"; box.checked = state.sets.includes(key);
          box.dataset.sacAggregateControl = "set"; box.dataset.set = key;
          wrapper.append(box, element("span", "", set.length ? set.map(position => labelOf.get(state.groupBy[position]) || state.groupBy[position]).join(" + ") : "Grand total"));
          list.append(wrapper);
        });
        page.append(list);
      }
      const addSort = this.root.querySelector("[data-sac-add-order]");
      addSort.hidden = !this.aggregateCanSort();
      addSort.disabled = !this.aggregateSortFields().length;
      const orders = element("div", "sac-order-list"); orders.dataset.sacAggregateOrders = "";
      this.renderOrders(orders, state.orders || [], this.aggregateSortFields(), false);
      if (this.aggregateCanSort()) page.append(orders);
      else page.append(element("p", "sac-help", "Subtotal rows use the published group order; choose explicit subtotal placement to enable custom sorting when supported."));
      const paging = element("div", "sac-inline-controls");
      paging.append(input("Limit", "limit", state.limit, "number"), input("Offset", "offset", state.offset, "number"));
      page.append(paging);
      this.renderAggregateErrors();
    }

    renderAggregateMeasureList() {
      this.renderAvailableFields("measure", [{id:"",path:"rows",label:"Count of rows",type:"rows",aggregates:["count"]},
        ...this.aggregateFields().filter(f => this.aggregateFunctions().some(fn => this.aggregateMeasureFields(fn).includes(f)))
          .map(f => ({...f, aggregates:f.aggregates.filter(fn => this.aggregateFunctions().includes(fn))}))]);
    }

    addAggregateMeasure(fn, field = "") {
      if (!this.aggregateFunctions().includes(fn) || (!field && fn !== "count")
          || field && !this.aggregateMeasureFields(fn).some(f => f.id === field)) return false;
      const taken = new Set([...this.aggregateState.groupBy, ...this.aggregateState.aggregates.map(aggregateAlias)]);
      const base = `${fn}${field ? `_${field}` : ""}`.replace(/[^A-Za-z0-9_]/g, "_");
      let alias = base, number = 2;
      while (taken.has(alias)) alias = `${base}_${number++}`;
      this.aggregateChanged(state => {state.aggregates.push({fn, field, alias});});
      this.announceChooser(`Added ${this.aggregateMeasureLabel({fn, field})}.`);
      return true;
    }

    aggregateFilterEdit(target) {
      const filter = this.filterFor(target);
      if (target.matches("[data-sac-filter-op]")) return this.aggregateChanged(() => {
        filter.op = target.value; filter.value = target.value === "date_shortcut" ? "this_week" : "";
        filter.end = ""; this.periodPrecisions.delete(filter);
      });
      else if (target.matches("[data-sac-filter-value]")) filter.value = target.value;
      else if (target.matches("[data-sac-filter-end]")) filter.end = target.value;
      else return;
      this.cancelQuery(); this.state.response=null; this.clearQueryResult(); this.syncAggregateRequest();
    }

    renameAggregate(index, alias) {
      const state = this.aggregateState, measure = state.aggregates[index];
      // Keep references attached to their measure while a partially typed alias
      // temporarily matches a different measure or group. Never serialize UI identity.
      const owners = this.aggregateAliasOwners ??= new WeakMap();
      const columns = state.aggregates.flatMap(item => this.aggregateMeasureIds({aggregates: [item]})
        .map((id, position) => ({item, id, position})));
      const next = this.aggregateMeasureIds({aggregates: [{...measure, alias}]});
      const update = (reference, key) => {
        const matches = columns.filter(column => column.id === reference[key]);
        const unique = reference[key] !== "" && matches.length === 1 && (key === "measure" || !state.groupBy?.includes(reference[key]));
        const owner = unique ? {...matches[0]} : owners.get(reference);
        if (!owner || owner.id !== reference[key]) return;
        if (owner.item === measure) reference[key] = owner.id = next[owner.position];
        owners.set(reference, owner);
      };
      (state.orders || []).forEach(order => update(order, "field"));
      if (state.pivot?.top) update(state.pivot.top, "measure");
      measure.alias = alias;
      const rank = this.root.querySelector('[data-sac-aggregate-control="pivot-top-measure"]');
      if (rank) {
        const ids = this.aggregateMeasureIds();
        const offset = rank.children.length - ids.length; // Optional "Choose a measure" entry.
        ids.forEach((id, i) => {
          rank.children[i + offset].value = id;
          rank.children[i + offset].textContent = id;
        });
        rank.value = state.pivot.top.measure;
      }
    }

    aggregateControl(target) {
      const name = target.dataset.sacAggregateControl, index = Number(target.dataset.index);
      if (name === "retarget") return this.changeAggregateTarget(target.value);
      if (name === "subtotal-position") return this.aggregateChanged(state => {
        if (target.value) state.subtotal_position = target.value;
        else {delete state.subtotal_position; if (state.grouping !== "none") {state.orders = []; delete state.ordersPresent;}}
      });
      if (name.startsWith("pivot-")) return this.aggregatePivotControl(target);
      if (name === "aggregate-alias" || name === "limit" || name === "offset") {
        // Typing must not rebuild the control being typed into.
        if (name === "aggregate-alias") {
          this.renameAggregate(index, target.value);
          const orders = this.root.querySelector("[data-sac-aggregate-orders]");
          if (orders) this.renderOrders(orders, this.aggregateState.orders, this.aggregateSortFields(), false);
        }
        else {
          this.aggregateState[name] = target.value === "" ? "" : Number(target.value);
          if (name === "limit" && this.aggregateState.importedPage) {
            this.aggregateState.importedPage.limit = target.value !== "";
            if (!this.aggregateState.importedPage.limit) this.aggregateState.limit = this.aggregateState.importedPage.initialLimit;
          }
        }
        this.cancelQuery(); this.state.response = null; this.clearQueryResult();
        return this.syncAggregateRequest();
      }
      if (name === "add-group" && (!this.aggregateGroupFields().some(f => f.id === target.value) || this.aggregateState.groupBy.includes(target.value))) return;
      if (name === "add-filter" && !this.queryFilterFields("aggregate").some(f => f.path === target.value && this.queryFilterOperators(f, "aggregate").length)) return;
      this.aggregateChanged((state) => {
        if (name === "add-filter" && target.value) {
          const field = this.queryFilterFields("aggregate").find(f=>f.path === target.value); if (!field) return;
          const ops = this.queryFilterOperators(field,"aggregate"); if (!ops.length) return;
          const op = field.type === "epoch_datetime" && ops.includes("on") ? "on" : ops.includes("eq") ? "eq" : ops[0];
          while (state.filters.some(f=>f.id === `aggregate-${this.nextFilterId}`)) this.nextFilterId++;
          state.filters.push({id:`aggregate-${this.nextFilterId++}`,field:field.path,op,value:field.type === "boolean" ? "true" : "",end:""});
        }
        else if (name === "add-group" && target.value) {
          state.groupBy.push(target.value); state.sets = [];
        }
        else if (name === "grouping") {
          if (!this.aggregateGroupingModes().some(mode => mode.value === target.value)) return;
          state.grouping = target.value; if (target.value !== "sets") state.sets = [];
          if (target.value === "none") delete state.subtotal_position;
          if (target.value !== "none" && !state.subtotal_position) {state.orders = []; delete state.ordersPresent;}
        }
        else if (name === "set") {
          const key = target.dataset.set;
          state.sets = target.checked ? [...new Set([...state.sets, key])] : state.sets.filter((set) => set !== key);
        }
      });
      if (name === "add-group") this.announceChooser(`Added group ${this.aggregateGroupFields().find(f => f.id === target.value)?.label || target.value}.`);
      if (name === "add-filter") this.announceChooser(`Added ${this.queryFilterFields("aggregate").find(f => f.path === target.value)?.label || target.value} filter.`);
    }

    aggregateAction(target) {
      const action = target.dataset.sacAggregateAction, index = Number(target.dataset.index);
      if (action === "pivot-add-value") return this.addAggregatePivotValue();
      if (action === "aggregate-add") return this.addAggregateMeasure("count");
      const group = action.startsWith("group-"), items = group ? this.aggregateState.groupBy : this.aggregateState.aggregates;
      if (!items[index]) return;
      const labelId = group ? items[index] : null;
      const label = group ? this.aggregateSelectedGroupFields().find(f => f.id === items[index])?.label || items[index] : this.aggregateMeasureLabel(items[index]);
      let position = index;
      this.aggregateChanged(state => {
        if (action.endsWith("-remove")) items.splice(index, 1);
        else {
          position = action.endsWith("-up") ? index - 1 : index + 1;
          if (position < 0 || position >= items.length) {position = index; return;}
          items.splice(position, 0, items.splice(index, 1)[0]);
        }
        if (group) {
          state.sets = []; delete state.selectGroupOrder;
          if (action.endsWith("-remove")) {
            if (state.pivot?.column === labelId) {
              delete state.pivot; delete state.pivotChoices; delete state.pivotInput; delete state.pivotInputError;
            }
            state.groupEntries = state.groupEntries?.filter(entry => entry.alias !== labelId);
            state.groupSelections = state.groupSelections?.filter(entry => entry.id !== labelId);
          }
          if (!items.length) {delete state.subtotal_position; state.grouping = "none"; state.orders = []; delete state.ordersPresent;}}
        this.pruneAggregateReferences(state);
      });
      this.announceChooser(`${action.endsWith("-remove") ? "Removed" : "Moved"} ${label}${action.endsWith("-remove") ? "" : ` to position ${position + 1}`}.`);
      const nodes = this.root.querySelectorAll(`[data-sac-aggregate-action="${group ? "group" : "aggregate"}-remove"]`);
      const focus = nodes[Math.min(position, nodes.length - 1)] || this.root.querySelector(`[data-sac-${group ? "group" : "measure"}-search]`);
      focus?.focus?.();
    }

    async runAggregate() {
      const editor = this.root.querySelector("[data-sac-request]");
      let request;
      try {
        request = JSON.parse(editor.value);
        this.validateQueryContext(request, "aggregate");
        if (!this.state.rawDirty) {
          const model = this.buildAggregateRequest(); this.renderAggregateErrors(model);
          if (model.errors.length) throw new Error(model.errors.join(" "));
          this.applyAsOf({}, this.aggregateState.asOf, "aggregate");
        }
      } catch (error) {
        this.setStatus("Invalid request JSON", "error", error);
        this.showLocalError(error.message, error);
        return;
      }
      const button = this.root.querySelector("[data-sac-run]");
      button.disabled = true; button.classList.add("is-running");
      this.root.querySelector("[data-sac-run-label]").textContent = "Running…";
      this.setStatus("Running query", "running");
      const started = performance.now();
      this.queryController?.abort();
      const sequence = this.querySequence = (this.querySequence || 0) + 1;
      const controller = this.queryController = new AbortController();
      const cancel = this.root.querySelector("[data-sac-cancel-query]");
      if (cancel) cancel.hidden = false;
      try {
        const response = await this.transportFetch(this.aggregateQueryPath, {
          method: "POST", credentials: this.credentials,
          headers: {"Content-Type": "application/json", Accept: "application/json", ...(this.csrfToken ? {"X-CSRF-Token": this.csrfToken} : {})},
          body: JSON.stringify(request), signal: controller.signal,
        });
        const text = await response.text();
        let payload;
        try { payload = text ? JSON.parse(text) : null; }
        catch (_error) { payload = {ok: false, error: {code: "invalid_response", message: text || "Empty response", details: {}}}; }
        if (sequence !== this.querySequence) return;
        if (payload?.ok === true) {
          const fingerprint = payload.data?.domain?.fingerprint;
          if (typeof fingerprint !== "string" || !fingerprint) throw new Error("Response needs a domain fingerprint.");
          if (request.domain && fingerprint !== request.domain.fingerprint) throw new Error("Domain fingerprint drift");
          if (request.features && payload.data?.features?.revision !== request.features.revision) throw new Error("Explorer features revision drift");
        }
        this.state.response = payload; this.nestedResult = null;
        this.renderResponse(payload);
        this.setStatus(`${response.status} ${response.statusText} · ${Math.round(performance.now() - started)} ms`, response.ok ? "success" : "error");
      } catch (error) {
        if (sequence !== this.querySequence) return;
        this.state.response = {ok: false, error: {code: error.name === "AbortError" ? "cancelled" : "network_error", message: error.message, details: {}}};
        this.renderResponse(this.state.response);
        this.setStatus(error.message, "error", error);
      } finally {
        if (sequence === this.querySequence) {
          button.disabled = false; button.classList.remove("is-running");
          this.root.querySelector("[data-sac-run-label]").textContent = "Run query";
          if (cancel) cancel.hidden = true;
        }
      }
    }

    cancelQuery() {
      this.querySequence = (this.querySequence || 0) + 1;
      this.queryController?.abort();
      const button = this.root.querySelector("[data-sac-run]");
      button.disabled = false;
      button.classList.remove("is-running");
      this.root.querySelector("[data-sac-run-label]").textContent = "Run query";
      this.root.querySelector("[data-sac-cancel-query]").hidden = true;
      this.setStatus("Query cancelled in this browser", "error");
    }

    async runResource() {
      const model = this.buildResourceRequest();
      if (model.errors.length) {
        this.setStatus("Invalid resource request", "error");
        this.showLocalError(model.errors.join(" "));
        return;
      }
      const button = this.root.querySelector("[data-sac-run]");
      button.disabled = true;
      button.classList.add("is-running");
      this.root.querySelector("[data-sac-run-label]").textContent = "Running…";
      this.setStatus("Running resource GET", "running");
      const started = performance.now();
      this.queryController?.abort();
      const sequence = this.querySequence = (this.querySequence || 0) + 1;
      const controller = this.queryController = new AbortController();
      const cancel = this.root.querySelector("[data-sac-cancel-query]");
      if (cancel) cancel.hidden = false;
      try {
        const response = await this.transportFetch(model.path, {
          method: "GET",
          credentials: this.credentials,
          headers: {Accept: "application/json"},
          signal: controller.signal,
        });
        const text = await response.text();
        let payload;
        try {
          payload = text ? JSON.parse(text) : null;
        } catch (_error) {
          payload = {ok: false, error: {code: "invalid_response", message: text || "Empty response", details: {}}};
        }
        if (sequence !== this.querySequence) return;
        this.state.response = payload;
        this.renderResponse(payload);
        this.setStatus(
          `${response.status} ${response.statusText} · ${Math.round(performance.now() - started)} ms`,
          response.ok ? "success" : "error",
        );
      } catch (error) {
        if (sequence !== this.querySequence) return;
        this.state.response = {ok: false, error: {code: "network_error", message: error.message, details: {}}};
        this.renderResponse(this.state.response);
        this.setStatus("Network error", "error");
      } finally {
        if (sequence !== this.querySequence) return;
        button.classList.remove("is-running");
        button.disabled = Boolean(this.buildResourceRequest().errors.length);
        this.root.querySelector("[data-sac-run-label]").textContent = "Run GET";
        if (cancel) cancel.hidden = true;
      }
    }

    downloadResponse(blob, filename) {
      const url = global.URL.createObjectURL(blob);
      const link = global.document.createElement("a");
      link.href = url;
      link.download = filename;
      link.hidden = true;
      global.document.body.append(link);
      link.click();
      link.remove();
      global.setTimeout(() => global.URL.revokeObjectURL(url), 0);
    }

    setStatus(text, kind, error) {
      const status = this.root.querySelector("[data-sac-response-status]");
      status.textContent = text;
      status.dataset.kind = kind || "";
      setNestedRefusal(status, kind === "error" ? error : null);
    }

    showLocalError(message, error) {
      setNestedRefusal(this.root.querySelector("[data-sac-response-status]"), error);
      this.state.response = {ok: false, error: {code: "invalid_request_json", message, details: {}}};
      this.renderResponse(this.state.response);
    }

    clearQueryResult() {
      this.resolvedTimezone = null;
      this.renderTimezone();
      setNestedRefusal(this.root.querySelector("[data-sac-response-status]"), null);
      const fingerprint = this.root.querySelector("[data-sac-response-fingerprint]"); if (fingerprint) {fingerprint.hidden = true; fingerprint.textContent = "";}
      const clock = this.root.querySelector("[data-sac-response-as-of]"); if (clock) {clock.hidden = true; clock.textContent = "";}
      for (const selector of ["[data-sac-result-head]", "[data-sac-result-body]"]) this.root.querySelector(selector)?.replaceChildren();
      const json = this.root.querySelector("[data-sac-response-json]"); if (json) json.textContent = "";
      const empty = this.root.querySelector("[data-sac-empty-response]"); if (empty) empty.hidden = false;
      const page = this.root.querySelector("[data-sac-page-info]"); if (page) {page.hidden = true;page.textContent = "";}
      const pager = this.root.querySelector("[data-sac-legacy-page-info]"); if (pager) pager.hidden = true;
      this.page = null;
    }

    renderNestedResponse(result, head, body) {
      const scalar = value => value === null ? "NULL" : String(value);
      const childHeader = fields => {
        const tr = element("tr", ""); fields.forEach(field=>tr.append(element("th","",field.label))); return tr;
      };
      const header = element("tr", "");
      result.columns.forEach(column=>{
        const th=element("th","sac-nested-header",column.label);
        if(column.type === "nested") {
          const schema=element("table","sac-nested-schema"),thead=element("thead","");
          schema.setAttribute("aria-label",`${column.label} selected child columns`);
          thead.append(childHeader(column.nestedFields));schema.append(thead);th.append(schema);
        }
        header.append(th);
      });head.append(header);
      if(!result.rows.length) {const tr=element("tr",""),td=element("td","","No rows");td.colSpan=result.columns.length;tr.append(td);body.append(tr);}
      result.rows.forEach(row=>{
        const tr=element("tr","");
        result.columns.forEach(column=>{
          const td=element("td","sac-nested-scalar"),value=row[column.id];
          if(column.type !== "nested") td.textContent=scalar(value);
          else if(!value.length) td.textContent="No children";
          else {
            const table=element("table","sac-nested-results"),thead=element("thead",""),tbody=element("tbody","");
            table.setAttribute("aria-label",`${column.label} complete children`);thead.append(childHeader(column.nestedFields));
            value.forEach(child=>{const cr=element("tr","");column.nestedFields.forEach(field=>cr.append(element("td","",scalar(child[field.id]))));tbody.append(cr);});
            table.append(thead,tbody);td.append(table);
          }tr.append(td);
        });body.append(tr);
      });
      const info=this.root.querySelector("[data-sac-page-info]");
      if(info) {info.hidden=false;info.textContent=result.metadata.canonical.hasMore ? "More rows available" : "No more rows";}
    }

    renderResponse(payload) {
      this.resolvedTimezone = null;
      if (payload?.ok === true && typeof payload.meta?.timezone === "string") {
        try { this.resolvedTimezone = global.SelectoCanonicalClient.assertTimezone(payload.meta.timezone); }
        catch { /* Ignore malformed optional display metadata. */ }
      }
      this.renderTimezone();
      this.resolvedAsOf = null;
      const echoed = payload?.ok === true && payload?.meta?.as_of;
      const resolved = payload?.meta?.as_of_date;
      if (asOfTokenLabel(echoed) && /^\d{4}-\d{2}-\d{2}$/.test(resolved || "")) {
        try {
          global.SelectoCanonicalClient.assertAsOf(resolved);
          this.resolvedAsOf = {profile: this.queryProfile, value: echoed, date: resolved};
        } catch { /* Ignore malformed optional display metadata. */ }
      }
      this.root.querySelectorAll(`[data-sac-as-of-control="${this.queryProfile}"]`).forEach(control => {
        this.renderAsOf(control.parentElement, this.queryProfile);
      });
      const fingerprint = this.root.querySelector("[data-sac-response-fingerprint]");
      if (fingerprint) {
        const value = payload?.ok === true && payload.data?.domain?.fingerprint;
        fingerprint.hidden = typeof value !== "string" || !value;
        fingerprint.textContent = fingerprint.hidden ? "" : `Domain fingerprint: ${value}`;
      }
      const clock = this.root.querySelector("[data-sac-response-as-of]");
      if (clock) {
        const value = payload?.ok === true && payload?.meta?.as_of;
        clock.hidden = typeof value !== "string" || !value;
        clock.textContent = clock.hidden ? "" : `As of ${this.asOfDisplay(value) || value}`;
      }
      this.root.querySelector("[data-sac-empty-response]").hidden = true;
      this.root.querySelector("[data-sac-response-json]").textContent = JSON.stringify(payload, null, 2);
      this.updateCurl();
      const head = this.root.querySelector("[data-sac-result-head]");
      const body = this.root.querySelector("[data-sac-result-body]");
      head.replaceChildren();
      body.replaceChildren();
      if (this.queryProfile === "nested" && this.nestedResult) {
        this.renderNestedResponse(this.nestedResult, head, body);
        this.switchResultTab("table"); return;
      }
      const data = payload && payload.data;
      const pageInfo = this.root.querySelector("[data-sac-page-info]");
      if (pageInfo) {
        pageInfo.hidden = typeof data?.page?.has_more !== "boolean";
        pageInfo.textContent = data?.page?.has_more ? "More rows available" : "No more rows";
      }
      let columns = data && Array.isArray(data.columns) ? data.columns : [];
      let rows = data && Array.isArray(data.rows) ? data.rows : [];
      if (this.queryProfile === "flat" && this.state.queryMethod === "get" && payload && payload.ok && isPlainObject(data)) {
        columns = Object.keys(data);
        rows = [data];
      }
      if (columns.length) {
        const tr = element("tr", "");
        const pivoted = columns.some(column => isPlainObject(column.pivot));
        const values = element("tr", "");
        let measureHeader;
        columns.forEach((column) => {
          const pivot = isPlainObject(column.pivot) ? column.pivot : null;
          if (pivoted && pivot) {
            // Preserve returned column order and ids, including host collision suffixes.
            if (measureHeader?.dataset.measure === pivot.measure) measureHeader.colSpan += 1;
            else {
              measureHeader = element("th", "", pivot.measure); measureHeader.colSpan = 1;
              measureHeader.dataset.measure = pivot.measure; measureHeader.scope = "colgroup"; tr.append(measureHeader);
            }
            const label = pivot.total === true ? "Total" : pivot.other === true ? "Other" : pivot.value === null ? "(empty)" : String(pivot.value);
            const th = element("th", "", label); th.title = columnId(column); th.scope = "col"; values.append(th);
          } else {
            measureHeader = null;
            const th = element("th", "", columnLabel(column));
            if (th.textContent !== columnId(column)) th.title = columnId(column);
            if (pivoted) th.rowSpan = 2;
            th.scope = "col"; tr.append(th);
          }
        });
        head.append(tr);
        if (pivoted) head.append(values);
        const rowMeta = this.queryProfile === "aggregate" && Array.isArray(data.row_meta) ? data.row_meta : [];
        rows.forEach((row, rowIndex) => {
          const kind = rowMeta[rowIndex] && rowMeta[rowIndex].kind;
          const resultRow = element("tr", kind === "total" ? "sac-total-row" : kind === "subtotal" ? "sac-subtotal-row" : "");
          if (kind) resultRow.dataset.sacRowKind = kind;
          columns.forEach((column, index) => {
            const value = rowValue(row, column, index);
            // In a subtotal or total row a group the row leaves out is not a NULL value.
            const leftOut = kind && kind !== "detail" && value === null && column.role === "group"
              && !aggregateRowHolds(rowMeta[rowIndex], column, columns);
            resultRow.append(element("td", leftOut ? "sac-rolled-up" : "", leftOut ? (kind === "total" ? "Total" : "All") : renderValue(value)));
          });
          body.append(resultRow);
        });
      } else {
        const tr = element("tr", "");
        const downloaded = data && data.download;
        const td = element("td", downloaded ? "" : "sac-error-cell", payload && payload.error
          ? `${payload.error.code}: ${payload.error.message}`
          : downloaded ? `Downloaded ${downloaded}` : "No tabular result.");
        td.colSpan = 1;
        tr.append(td);
        body.append(tr);
      }
      this.renderPageInfo(payload);
      this.switchResultTab(columns.length ? "table" : "json");
    }

    // A query page: which rows it holds and, from the API's has_more, whether more follow.
    pageInfo(payload) {
      const data = payload && payload.ok && payload.data;
      if ((this.queryProfile === "flat" && this.state.queryMethod === "get") || !isPlainObject(data)) return null;
      const canonical = data.format === "selecto.remote-query-result";
      const aggregate = this.queryProfile === "aggregate";
      const page = (canonical || aggregate && isPlainObject(data.page)) ? data.page : data;
      if (!isPlainObject(page) || typeof page.has_more !== "boolean") return null;
      if (canonical && (data.format_version !== 1 || this.state.rawDirty || this.rootMode || this.queryProfile !== "flat" ||
          !Number.isInteger(page.offset) || page.offset < 0 || !Number.isInteger(page.limit) || page.limit < 1 ||
          !Number.isInteger(data.row_count) || data.row_count < 0 || data.row_count > page.limit ||
          !Array.isArray(data.rows) || data.row_count !== data.rows.length)) return null;
      const draft = aggregate ? this.aggregateState : this.state;
      const offset = Number.isInteger(page.offset) ? page.offset : Number.parseInt(draft.offset, 10) || 0;
      const limit = Number.isInteger(page.limit) ? page.limit : Number.parseInt(draft.limit, 10) || 0;
      const returned = canonical ? data.row_count : Number.isInteger(data.returned) ? data.returned : (Array.isArray(data.rows) ? data.rows.length : 0);
      const text = returned
        ? `Rows ${offset + 1}–${offset + returned}${page.has_more ? "; more rows follow" : "; no more rows"}`
        : (offset ? `No rows after row ${offset}` : "No rows");
      return {offset, limit, returned, hasMore: page.has_more, text};
    }

    renderPageInfo(payload) {
      const container = this.root.querySelector("[data-sac-legacy-page-info]");
      if (!container) return;
      const info = this.pageInfo(payload);
      this.page = info;
      container.hidden = !info;
      if (!info) return;
      container.querySelector("[data-sac-page-text]").textContent = info.text;
      // Paging changes the chooser's offset, so it is not offered for manually edited JSON.
      const editable = !this.state.rawDirty && !this.rootMode && ["flat", "aggregate"].includes(this.queryProfile) && info.limit > 0 && (this.queryProfile !== "aggregate" || this.aggregateState.groupBy.length > 0);
      container.querySelector("[data-sac-next-page]").hidden = !(editable && info.hasMore);
      container.querySelector("[data-sac-previous-page]").hidden = !(editable && info.offset > 0);
    }

    // Runs the next or previous page of the query just run.
    goToPage(direction) {
      const info = this.page;
      if (!info || this.state.rawDirty || this.rootMode || !["flat", "aggregate"].includes(this.queryProfile) || !info.limit) return;
      if (this.queryProfile === "aggregate") {
        if (!this.aggregateState.groupBy.length || direction === "next" && !info.hasMore) return;
        const offset = direction === "next" ? info.offset + info.limit : Math.max(0, info.offset - info.limit);
        const max = this.aggregateFeatures.limits?.max_offset;
        if (max !== undefined && offset > max) return;
        this.aggregateChanged(state => {state.limit = info.limit; state.offset = offset;});
        return this.run();
      }
      this.state.limit = info.limit;
      this.state.offset = direction === "next" ? info.offset + info.limit : Math.max(0, info.offset - info.limit);
      this.changed();
      return this.run();
    }

    async copy(text, source) {
      const button = source.closest("button") || source;
      const original = button.textContent;
      try {
        await navigator.clipboard.writeText(text);
        button.textContent = "Copied";
      } catch (_error) {
        button.textContent = "Copy failed";
      }
      global.setTimeout(() => (button.textContent = original), 1200);
    }

    renderFatal(error) {
      this.root.replaceChildren();
      const panel = element("section", "sac-fatal");
      setNestedRefusal(panel, error);
      panel.append(element("span", "sac-kicker", "API Console"), element("h1", "", "Could not load the API"), element("p", "", error.status ? `${error.status} ${error.code}: ${error.message}` : error.message || String(error)));
      const retry = element("button", "sac-button sac-primary", "Retry");
      retry.type = "button";
      retry.addEventListener("click", () => global.location.reload());
      panel.append(retry);
      this.root.append(panel);
    }
  }

  function mountAll(rootDocument) {
    const currentDocument = rootDocument || global.document;
    if (!currentDocument) return [];
    return Array.from(currentDocument.querySelectorAll("[data-selecto-api-console]"), (root) => {
      const consoleInstance = new APIConsole(root);
      consoleInstance.start();
      return consoleInstance;
    });
  }

  const api = {
    version: "0.5.0",
    APIConsole,
    DATE_SHORTCUTS,
    associationIsMany,
    collectFields,
    collectFieldsFromDescription,
    aggregateSetChoices,
    aggregateRowHolds,
    usableAggregateFeatures,
    collectFilterFields,
    fieldSignature,
    pickTones,
    operatorsForField,
    compareSemanticFields,
    discoverQueryResponseFormats,
    discoverResourceDateFormats,
    fieldRoleAllowed,
    initialFilterOperator,
    operationHeaderSpecs,
    writeExtensionSpecs,
    schemaExample,
    downloadFilename,
    initialSurfaceTab,
    pathWithDownloadFilename,
    safeResourcePathTemplate,
    resourceRequestPath,
    fieldTraversesMany,
    suggestedDownloadFilename,
    validateDownloadFilename,
    normalizeCurlAuth,
    discoverCanonicalAPI,
    mountAll,
    normalizeAPIBase,
    requestPayloadFromLocation,
    nestedStateFromLocation,
    operatorsForType,
    writeControlKind,
    writeFieldRequired,
    writeRequiredValueMissing,
    renderValue,
    columnId,
    columnLabel,
    rowValue,
    segmentParameterSpecs,
  };
  global.SelectoAPIConsole = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof global.document !== "undefined" && global.addEventListener) {
    global.addEventListener("DOMContentLoaded", () => mountAll(global.document));
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
