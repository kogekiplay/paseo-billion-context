function scalar(value: string, previous?: string) {
  const match = /^(["'])([^"'\\]+)\1\s*(?:#.*)?$/.exec(value);
  if (!match || previous !== undefined) throw new Error("Invalid or duplicate Codex setting");
  return match[2];
}

// A continuation in an array or inline table can look like a section or a
// routing key. Count delimiters only outside strings and comments.
function nesting(line: string, depth: number) {
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quote) {
      if (char === quote) quote = "";
      else if (quote === '"' && char === "\\") i++;
    } else if (char === "#") {
      break;
    } else if (char === '"' || char === "'") {
      if (line.startsWith(char.repeat(3), i)) throw new Error("Multiline Codex string");
      quote = char;
    } else if (char === "[" || char === "{") {
      depth++;
    } else if (char === "]" || char === "}") {
      depth--;
      if (depth < 0) throw new Error("Unbalanced Codex configuration");
    }
  }
  if (quote) throw new Error("Unterminated Codex string");
  return depth;
}

const routingKeys = ["model_provider", "profile", "model_providers", "openai_base_url", "base_url", "wire_api"];
const providerId = /^[A-Za-z0-9_-]+$/;

function selectedTable(header: string, provider: string) {
  if (/^\[+\s*["']/.test(header) && header.includes("\\")) throw new Error("Ambiguous Codex table");
  if (!/^\[+\s*["']?model_providers\b/.test(header)) return false;
  const parts = header.slice(1, -1).split(".").map(part => part.trim());
  if (!header.endsWith("]") || parts[0] !== "model_providers" || !providerId.test(parts[1] ?? "")) {
    throw new Error("Unsupported Codex provider table");
  }
  return parts.length === 2 && parts[1] === provider;
}

// Read only routing keys. A section ends at *any* next table, including a
// provider's nested http_headers table. Never serialize a provider into argv.
export function codexConfig(toml: string, configured: boolean) {
  let section: "root" | "selected" | "other" = "root";
  let provider: string | undefined;
  let rawOpenaiUrl: string | undefined;
  let baseUrl: string | undefined;
  let wireApi: string | undefined;
  let found = false;
  let disableMcp = false;
  let depth = 0;

  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const customId = provider === "openai" ? undefined : provider;
    if (section === "root" || customId) {
      const continuation = depth > 0;
      depth = nesting(line, depth);
      if (continuation) continue;
    }
    if (line.startsWith("[")) {
      section = "other";
      const header = line.split("#", 1)[0].trimEnd();
      if (header === "[mcp_servers.bili]") disableMcp = true;
      if (customId && selectedTable(header, customId)) {
        if (found) throw new Error("Duplicate Codex provider table");
        found = true;
        section = "selected";
      }
      continue;
    }
    if (section === "other") continue;
    const equals = line.indexOf("=");
    if (equals < 0) continue;
    const key = line.slice(0, equals).trimEnd();
    const value = line.slice(equals + 1).trimStart();
    if (key.startsWith('"') || key.startsWith("'")) {
      if (key.includes("\\") || routingKeys.includes(key.slice(1, -1))) throw new Error("Ambiguous Codex key");
      continue;
    }
    if (section === "root") {
      if (key === "profile" || /^model_providers\b/.test(key)) {
        throw new Error("Unsupported Codex provider selection");
      }
      if (key === "model_provider") {
        provider = scalar(value, provider);
        if (!providerId.test(provider) || (provider !== "openai" && !configured)) {
          throw new Error("Unsupported Codex provider selection");
        }
      }
      if (key === "openai_base_url" && configured) {
        if (rawOpenaiUrl !== undefined) throw new Error("Duplicate Codex endpoint");
        rawOpenaiUrl = value;
      }
    } else {
      if (key === "base_url") baseUrl = scalar(value, baseUrl);
      if (key === "wire_api") wireApi = scalar(value, wireApi);
    }
  }
  if (depth) throw new Error("Incomplete Codex configuration");
  if (!provider || provider === "openai") {
    const target = rawOpenaiUrl === undefined ? undefined : scalar(rawOpenaiUrl);
    return { key: "openai_base_url", target, disableMcp };
  }
  if (!baseUrl || wireApi !== "responses") throw new Error("Missing or unsupported Codex endpoint");
  return { key: `model_providers.${provider}.base_url`, target: baseUrl, disableMcp };
}
