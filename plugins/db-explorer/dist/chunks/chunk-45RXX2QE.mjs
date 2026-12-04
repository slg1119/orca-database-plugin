import { createRequire as __cr } from 'node:module'; import { fileURLToPath as __fu } from 'node:url'; import { dirname as __dn } from 'node:path'; const require = __cr(import.meta.url); const __filename = __fu(import.meta.url); const __dirname = __dn(__filename);

// src/shared/nosql/mongodb-uri.ts
function sanitizeMongoUri(input) {
  const value = input.trim();
  if (!/^mongodb(?:\+srv)?:\/\//i.test(value)) throw new Error("Connection string must start with mongodb:// or mongodb+srv://");
  const schemeEnd = value.indexOf("://") + 3;
  const tail = value.slice(schemeEnd);
  const authorityEnd = tail.search(/[/?#]/);
  const end = authorityEnd < 0 ? tail.length : authorityEnd;
  const authority = tail.slice(0, end);
  const at = authority.lastIndexOf("@");
  if (at < 0) return { connectionString: value };
  const userInfo = authority.slice(0, at);
  const colon = userInfo.indexOf(":");
  const decode = (part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  };
  const username = decode(colon < 0 ? userInfo : userInfo.slice(0, colon));
  const password = colon < 0 ? void 0 : decode(userInfo.slice(colon + 1));
  const sanitized = value.slice(0, schemeEnd) + authority.slice(at + 1) + tail.slice(end);
  return { connectionString: sanitized, ...username ? { username } : {}, ...password ? { password } : {} };
}

export {
  sanitizeMongoUri
};
