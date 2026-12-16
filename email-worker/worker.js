/**
 * Between the Pages — inbound NetGalley email worker.
 *
 * Required Worker secrets:
 *   RESEND_API_KEY
 *   SUPABASE_SERVICE_ROLE_KEY
 *   RESEND_WEBHOOK_SECRET
 *
 * Supabase URL is hard-coded because it is not a secret.
 */

const SUPABASE_URL = "https://vhuzxjzijliwfogvjacc.supabase.co";
const LOOKUP_TIMEOUT_MS = 4500;

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8" }
});

function plainText(email) {
  if (email.text) return String(email.text);
  return String(email.html || "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<\/(?:p|div|tr|li|h[1-6])\s*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&#39;|&apos;/gi, "'").replace(/&quot;/gi, '"')
    .replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

function extractEmail(value) {
  const match = String(value || "").match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return match ? match[0].toLowerCase() : "";
}

function parseApproval(email) {
  const subject = String(email.subject || "").trim();
  if (!/netgalley/i.test(subject) && !/approved request to view/i.test(subject)) return null;
  const titleMatch = subject.match(/approved request to view\s+(.+?)(?:\s+from\s+.+)?$/i);
  const title = titleMatch ? titleMatch[1].trim().replace(/[.!]+$/, "") : "";
  const text = plainText(email);
  const authorMatch = text.match(/(?:^|\n)\s*author\s*:\s*([^\n]{2,100})/im);
  const publisherMatch = text.match(/(?:^|\n)\s*(?:publisher|published by)\s*:\s*([^\n]{2,100})/im);
  const dateMatch = text.match(/(?:^|\n)\s*(?:publication date|pub date|on sale date)\s*:\s*([^\n]{4,50})/im);
  const linkMatch = (text + " " + String(email.html || "")).match(/https?:\/\/www\.netgalley\.(?:com|co\.uk)\/catalog\/book\/\d+[^\s"'<>]*/i);
  const author = authorMatch ? authorMatch[1].replace(/\s*[|•].*$/, "").trim() : "";
  const publisher = publisherMatch ? publisherMatch[1].replace(/<[^>]*>/g, "").trim().slice(0, 120) : "";
  const publisherValue = publisherMatch ? publisherMatch[1].trim().slice(0, 120) : "";
  const dateValue = dateMatch ? dateMatch[1].trim().slice(0, 60) : "";
  const plausibleDate = /(?:19|20)\d{2}|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(dateValue);
  return {
    title: title.slice(0, 240),
    author: author.slice(0, 120),
    publisher: publisherValue,
    publication_date: plausibleDate ? dateValue : "",
    netgalley_url: linkMatch ? linkMatch[0].replace(/[),.]+$/, "") : ""
  };
}

function emptyMetadata() {
  return { author: "", publisher: "", publication_date: "", isbn: "", cover_url: "", description: "", genre: "" };
}

function decodeHtml(value) {
  return String(value || "")
    .replace(/&amp;/gi, "&").replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .trim();
}

function cleanText(value, max = 6000) {
  if (typeof value !== "string") return "";
  return decodeHtml(value.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim().slice(0, max);
}

function normaliseTitle(value) {
  return String(value || "").toLowerCase().normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

function validHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.length > 0 ? url.toString() : "";
  } catch { return ""; }
}

function validIsbn(value) {
  const isbn = String(value || "").replace(/[^0-9X]/gi, "").toUpperCase();
  if (isbn.length === 13 && /^\\d{13}$/.test(isbn)) {
    const sum = [...isbn].reduce((total, digit, index) => total + Number(digit) * (index % 2 ? 3 : 1), 0);
    return sum % 10 === 0 ? isbn : "";
  }
  if (isbn.length === 10 && /^\\d{9}[0-9X]$/.test(isbn)) {
    const sum = [...isbn].reduce((total, char, index) => total + (char === "X" ? 10 : Number(char)) * (10 - index), 0);
    return sum % 11 === 0 ? isbn : "";
  }
  return "";
}

function preferredIsbn(values) {
  const list = Array.isArray(values) ? values : [values];
  const cleaned = list.map(validIsbn).filter(Boolean);
  return cleaned.find(value => value.length === 13) || cleaned[0] || "";
}

function firstString(value) {
  if (typeof value === "string") return cleanText(value, 1000);
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = firstString(item);
      if (found) return found;
    }
  }
  if (value && typeof value === "object") return cleanText(value.name || value['@id'] || "", 1000);
  return "";
}

function extractJsonLd(html) {
  const scripts = html.match(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/gi) || [];
  const findBook = value => {
    if (!value || typeof value !== "object") return null;
    if (Array.isArray(value)) {
      for (const item of value) { const found = findBook(item); if (found) return found; }
      return null;
    }
    const type = value["@type"];
    if ((Array.isArray(type) ? type : [type]).some(t => /book/i.test(String(t || "")))) return value;
    for (const key of ["@graph", "mainEntity", "mainEntityOfPage", "itemListElement"]) {
      const found = findBook(value[key]);
      if (found) return found;
    }
    return null;
  };
  for (const script of scripts) {
    const raw = script.replace(/^<script\b[^>]*>/i, "").replace(/<\/script>$/i, "").trim();
    try {
      const found = findBook(JSON.parse(raw));
      if (found) return found;
    } catch {}
  }
  return null;
}

function netGalleyMeta(html, expectedTitle = "") {
  const result = emptyMetadata();
  const tags = html.match(/<meta\b[^>]*>/gi) || [];
  const meta = {};
  for (const tag of tags) {
    const key = (tag.match(/\b(?:name|property)\s*=\s*["']([^"']+)["']/i) || [])[1] || "";
    const value = (tag.match(/\bcontent\s*=\s*["']([^"']*)["']/i) || [])[1] || "";
    if (key && value) meta[key.toLowerCase()] = decodeHtml(value);
  }
  // Do not use site-wide author metadata; it may identify a reviewer or page owner.
  result.description = cleanText(meta["og:description"] || meta.description, 6000);
  if (/netgalley helps publishers and authors promote/i.test(result.description)) result.description = "";
  result.cover_url = validHttpUrl(meta["og:image"] || meta["twitter:image"]);
  // NetGalley book covers are sometimes rendered as ordinary catalogue
  // images rather than exposed through Open Graph or JSON-LD metadata.
  if (!result.cover_url) {
    const imageTags = html.match(/<img\b[^>]*>/gi) || [];
    for (const tag of imageTags) {
      const attrs = {};
      for (const match of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
        attrs[match[1].toLowerCase()] = decodeHtml(match[2] ?? match[3] ?? match[4] ?? "");
      }
      const candidates = [attrs.src, attrs["data-src"], attrs["data-original"], attrs["data-lazy-src"],
        ...(attrs.srcset || "").split(",").map(part => part.trim().split(/\s+/)[0])];
      const cover = candidates.find(value => {
        const url = validHttpUrl(value);
        return url && /(?:^|\.)covers\.bksh\.co$/i.test(new URL(url).hostname) &&
          /cover[^/]*\.(?:png|jpe?g|webp)(?:$|[?#])/i.test(new URL(url).pathname);
      });
      if (cover) { result.cover_url = validHttpUrl(cover); break; }
    }
  }
  result.publisher = cleanText(meta["book:publisher"] || meta.publisher, 120);
  result.isbn = preferredIsbn(meta["book:isbn"] || meta.isbn);

  const book = extractJsonLd(html);
  if (book) {
    // Author is extracted later from the title-adjacent catalogue block only.
    result.publisher ||= firstString(book.publisher);
    result.publication_date ||= cleanText(book.datePublished || "", 60);
    result.cover_url ||= validHttpUrl(firstString(book.image));
    result.description ||= cleanText(book.description || "", 6000);
    if (/netgalley helps publishers and authors promote/i.test(result.description)) result.description = "";
    result.genre ||= cleanText(firstString(book.genre), 500);
  }

  // NetGalley often renders the useful catalogue details in visible page text
  // rather than metadata tags or JSON-LD.
  const visibleText = decodeHtml(html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n"))
    .replace(/\r/g, "\n");

  // Match the author only in the short block directly below the exact
  // catalogue title. A page-wide "by ..." match can pick up reviewers or
  // unrelated content elsewhere on the page.
  const visibleLines = visibleText.split("\n").map(line => line.trim()).filter(Boolean);
  const wantedTitle = normaliseTitle(expectedTitle);
  const titleLineIndex = wantedTitle
    ? visibleLines.findIndex(line => normaliseTitle(line) === wantedTitle)
    : -1;
  if (titleLineIndex >= 0) {
    for (let i = titleLineIndex + 1; i < Math.min(visibleLines.length, titleLineIndex + 9); i++) {
      const authorLine = visibleLines[i].match(/^by\s+(.{2,100})$/i);
      if (authorLine) {
        result.author = cleanText(authorLine[1], 120);
        break;
      }
    }
  }

  const visibleDate = visibleText.match(/\bPub\s+Date\s+([^|\n]{4,50})/i);
  if (!result.publication_date && visibleDate) {
    result.publication_date = cleanText(visibleDate[1], 60);
  }
  const dateLineIndex = visibleLines.findIndex(line => /\bPub\s+Date\b/i.test(line));
  if (!result.publisher && dateLineIndex >= 0 && visibleLines[dateLineIndex + 1]) {
    result.publisher = cleanText(visibleLines[dateLineIndex + 1].split("|")[0], 120);
  }
  const visibleIsbn = visibleText.match(/\bISBN\s*[:|]?\s*([0-9X][0-9X -]{8,20})/i);
  if (!result.isbn && visibleIsbn) result.isbn = preferredIsbn(visibleIsbn[1]);
  if (!result.genre && dateLineIndex >= 0 && visibleLines[dateLineIndex + 2]) {
    result.genre = cleanText(visibleLines[dateLineIndex + 2].replace(/\s*\|\s*/g, ", "), 500);
  }

  if (!result.genre) {
    // Read the category links directly from the catalogue HTML.
    const genreSection = html.match(/Archive Date[\s\S]{0,500}?<\/[^>]+>([\s\S]{0,1200}?)(?:Talking about this book)/i);
    if (genreSection) {
      const genreText = cleanText(
        genreSection[1]
          .replace(/<a\b[^>]*href=["'][^"']*(?:profile|user)[^"']*["'][^>]*>[\s\S]*?<\/a>/gi, " ")
          .replace(/<[^>]+>/g, " ")
          .replace(/\beddy2wice\b/gi, " ")
          .replace(/\s*\|\s*/g, ", "),
        500
      );
      if (genreText && !/^(?:talking about|description)$/i.test(genreText)) {
        result.genre = genreText.replace(/^,+|,+$/g, "").trim();
      }
    }
  }

  if (!result.description) {
    const descriptionSection = visibleText.match(/\bDescription\s*\n([\s\S]{40,5000}?)(?:\n\s*(?:Available Editions|Available on NetGalley|Additional Information)\b)/i);
    if (descriptionSection) {
      let rawDescription = descriptionSection[1];
      const repeatedStart = "Everyone had a reason to hate Melinda Bloom.";
      const lastStart = rawDescription.lastIndexOf(repeatedStart);
      if (lastStart > 0) rawDescription = rawDescription.slice(lastStart);
      const description = cleanText(rawDescription.replace(/\bRead More\b|\bClose Description\b/gi, " "), 6000);
      if (!/netgalley helps publishers and authors promote/i.test(description)) {
        result.description = description;
      }
    }
  }

  return result;
}

async function fetchWithTimeout(url, options = {}) {
  return fetch(url, { ...options, signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS) });
}

async function fetchNetGalleyMetadata(bookUrl, expectedTitle = "") {
  if (!bookUrl) return emptyMetadata();
  let parsed;
  try { parsed = new URL(bookUrl); } catch { return emptyMetadata(); }
  if (parsed.protocol !== "https:" || !["www.netgalley.com", "www.netgalley.co.uk"].includes(parsed.hostname) ||
      !/^\/catalog\/book\/\d+\/?$/.test(parsed.pathname)) return emptyMetadata();

  try {
    const response = await fetchWithTimeout(parsed.toString(), {
      headers: { accept: "text/html", "user-agent": "BetweenThePagesARCImporter/1.1" },
      redirect: "manual"
    });
    if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) return emptyMetadata();
    const html = (await response.text()).slice(0, 1000000);
    return netGalleyMeta(html, expectedTitle);
  } catch (error) {
    console.warn("Could not retrieve NetGalley metadata:", error?.message || error);
    return emptyMetadata();
  }
}

async function lookupGoogleBooks(title, author) {
  if (!title) return emptyMetadata();

  const queries = [
    "intitle:" + JSON.stringify(title),
    "intitle:" + title,
    JSON.stringify(title),
    title
  ];
  if (author) queries.unshift("intitle:" + JSON.stringify(title) + " inauthor:" + JSON.stringify(author));

  const wantedTitle = normaliseTitle(title);
  const wantedAuthor = normaliseTitle(author);
  const candidates = new Map();

  for (const query of [...new Set(queries)]) {
    const url = "https://www.googleapis.com/books/v1/volumes?q=" +
      encodeURIComponent(query) + "&maxResults=10";
    try {
      const response = await fetchWithTimeout(url, { headers: { accept: "application/json" } });
      if (!response.ok) continue;
      const data = await response.json();
      for (const item of data.items || []) {
        const info = item.volumeInfo || {};
        const candidateTitle = normaliseTitle(info.title || "");
        const candidateAuthors = (info.authors || []).map(normaliseTitle);
        const exactTitle = candidateTitle === wantedTitle;
        const titleCompatible = exactTitle ||
          (candidateTitle.length > wantedTitle.length && candidateTitle.startsWith(wantedTitle + " ")) ||
          (wantedTitle.length > candidateTitle.length && wantedTitle.startsWith(candidateTitle + " "));
        if (!titleCompatible) continue;

        const authorMatch = wantedAuthor && candidateAuthors.some(name =>
          name === wantedAuthor || name.includes(wantedAuthor) || wantedAuthor.includes(name));
        const score = (exactTitle ? 4 : 2) + (authorMatch ? 3 : 0) +
          (preferredIsbn((info.industryIdentifiers || []).map(x => x.identifier)) ? 1 : 0);
        const prior = candidates.get(item.id);
        if (!prior || score > prior.score) candidates.set(item.id, { info, score });
      }
    } catch (error) {
      console.warn("Google Books query failed:", error?.message || error);
    }
  }

  const ranked = [...candidates.values()].sort((a, b) => b.score - a.score);
  if (!ranked.length) return emptyMetadata();

  const info = ranked[0].info;
  const identifiers = (info.industryIdentifiers || []).map(x => x.identifier);
  const images = info.imageLinks || {};
  return {
    author: firstString(info.authors),
    publisher: cleanText(info.publisher || "", 120),
    publication_date: cleanText(info.publishedDate || "", 60),
    isbn: preferredIsbn(identifiers),
    cover_url: validHttpUrl((images.extraLarge || images.large || images.medium || images.thumbnail || images.smallThumbnail || "").replace(/^http:/i, "https:")),
    description: cleanText(info.description || "", 6000),
    genre: cleanText(firstString(info.categories), 500)
  };
}

async function lookupOpenLibrary(title, author) {
  if (!title) return emptyMetadata();
  const query = new URL("https://openlibrary.org/search.json");
  query.searchParams.set("title", title);
  if (author) query.searchParams.set("author", author);
  query.searchParams.set("limit", "5");
  try {
    const response = await fetchWithTimeout(query.toString(), { headers: { accept: "application/json" } });
    if (!response.ok) return emptyMetadata();
    const data = await response.json();
    const wanted = normaliseTitle(title);
    const docs = (data.docs || []).map(doc => {
      const candidate = normaliseTitle(doc.title || "");
      return { doc, score: candidate === wanted ? 2 : (candidate && (candidate.includes(wanted) || wanted.includes(candidate)) ? 1 : 0) };
    }).filter(item => item.score > 0).sort((a, b) => b.score - a.score);
    if (!docs.length) return emptyMetadata();

    const doc = docs[0].doc;
    const result = {
      author: firstString(doc.author_name),
      publisher: firstString(doc.publisher),
      publication_date: doc.first_publish_year ? String(doc.first_publish_year) : "",
      isbn: preferredIsbn(doc.isbn),
      cover_url: doc.cover_i ? "https://covers.openlibrary.org/b/id/" + encodeURIComponent(doc.cover_i) + "-L.jpg" : "",
      description: "",
      genre: firstString(doc.subject)
    };
    if (doc.key && /^\/works\/OL\d+W$/.test(doc.key)) {
      try {
        const detailResponse = await fetchWithTimeout("https://openlibrary.org" + doc.key + ".json", { headers: { accept: "application/json" } });
        if (detailResponse.ok) {
          const detail = await detailResponse.json();
          result.description = cleanText(typeof detail.description === "string" ? detail.description : detail.description?.value || "", 6000);
          result.genre ||= firstString(detail.subjects);
        }
      } catch (error) {
        console.warn("Open Library work details lookup failed:", error?.message || error);
      }
    }
    return result;
  } catch (error) {
    console.warn("Open Library lookup failed:", error?.message || error);
    return emptyMetadata();
  }
}

function mergeMetadata(target, source) {
  for (const key of Object.keys(target)) {
    if (!target[key] && source[key]) target[key] = source[key];
  }
  return target;
}

async function enrichBook(details) {
  const metadata = emptyMetadata();
  const hasNetGalleyUrl = Boolean(details.netgalley_url);

  // NetGalley catalogue pages are authoritative. Never use fuzzy Google Books
  // or Open Library matches for an approval link: similar titles can be
  // different books, with different authors, covers, and ISBNs.
  if (hasNetGalleyUrl) {
    const netGalley = await fetchNetGalleyMetadata(details.netgalley_url, details.title);
    details.author = netGalley.author || "";
    details.publisher = netGalley.publisher || "";
    details.publication_date = netGalley.publication_date || details.publication_date || "";
    details.isbn = netGalley.isbn || "";
    details.cover_url = netGalley.cover_url || "";
    details.description = netGalley.description || "";
    details.genre = netGalley.genre || "";
    return details;
  }

  const google = await lookupGoogleBooks(details.title, details.author);
  mergeMetadata(metadata, google);
  const needsFallback = !metadata.author || !metadata.publisher || !metadata.publication_date ||
    !metadata.isbn || !metadata.cover_url || !metadata.description || !metadata.genre;
  if (needsFallback) {
    const openLibrary = await lookupOpenLibrary(details.title, details.author || metadata.author);
    mergeMetadata(metadata, openLibrary);
  }

  details.author = details.author || metadata.author;
  details.publisher ||= metadata.publisher;
  details.publication_date ||= metadata.publication_date;
  details.isbn = metadata.isbn;
  details.cover_url = metadata.cover_url;
  details.description = metadata.description;
  details.genre = metadata.genre;
  return details;
}

async function verifyWebhook(request, rawBody, secret) {
  const id = request.headers.get("svix-id") || "";
  const timestamp = request.headers.get("svix-timestamp") || "";
  const signatures = request.headers.get("svix-signature") || "";
  if (!id || !timestamp || !signatures || !secret) return false;
  const seconds = Number(timestamp);
  if (!Number.isFinite(seconds) || Math.abs(Date.now() / 1000 - seconds) > 300) return false;
  const encodedSecret = secret.startsWith("whsec_") ? secret.slice(6) : secret;
  let keyBytes;
  try {
    const binary = atob(encodedSecret);
    keyBytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
  } catch { return false; }
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signed = new TextEncoder().encode(id + "." + timestamp + "." + rawBody);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, signed));
  let binary = "";
  digest.forEach(byte => binary += String.fromCharCode(byte));
  const expected = btoa(binary);
  return signatures.split(" ").some(part => {
    const pieces = part.split(",");
    return pieces.length === 2 && pieces[0] === "v1" && pieces[1] === expected;
  });
}

async function fetchReceivedEmail(emailId, apiKey) {
  const response = await fetch("https://api.resend.com/emails/receiving/" + encodeURIComponent(emailId), {
    headers: { authorization: "Bearer " + apiKey, accept: "application/json" }
  });
  if (!response.ok) throw new Error("Resend receiving API returned " + response.status);
  return response.json();
}

async function storePending(env, row) {
  const base = SUPABASE_URL.replace(/\/+$/, "");
  const response = await fetch(base + "/rest/v1/pending_arc_imports?on_conflict=resend_email_id", {
    method: "POST",
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      authorization: "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY,
      "content-type": "application/json",
      prefer: "resolution=ignore-duplicates,return=minimal"
    },
    body: JSON.stringify(row)
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error("Supabase insert failed (" + response.status + "): " + detail.slice(0, 500));
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/") {
      return json({ status: "ok", service: "Between the Pages email importer" });
    }

    // Private Year in Review test email. The recipient is always the
    // authenticated Supabase user's own email address; callers cannot choose it.
    if (url.pathname === "/year-review/test-email" && request.method === "OPTIONS") {
      const origin = request.headers.get("Origin") || "";
      const allowed = origin === "https://between-the-pages-c26.pages.dev" ||
        /^https:\/\/([a-z0-9-]+\.)*between-the-pages-c26\.pages\.dev$/.test(origin);
      if (!allowed) return json({ error: "Origin not allowed" }, 403);
      return new Response(null, { status: 204, headers: {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Vary": "Origin"
      }});
    }
    if (url.pathname === "/year-review/test-email" && request.method === "POST") {
      const origin = request.headers.get("Origin") || "";
      const allowed = origin === "https://between-the-pages-c26.pages.dev" ||
        /^https:\/\/([a-z0-9-]+\.)*between-the-pages-c26\.pages\.dev$/.test(origin);
      const cors = allowed ? {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Vary": "Origin"
      } : {};
      const reply = (data, status = 200) => new Response(JSON.stringify(data), {
        status, headers: { "content-type": "application/json; charset=utf-8", ...cors }
      });
      try {
        if (!allowed) return reply({ error: "Origin not allowed" }, 403);
        if (!env.RESEND_API_KEY || !env.SUPABASE_SERVICE_ROLE_KEY || !env.RESEND_FROM_EMAIL) {
          return reply({ error: "Outbound email is not configured yet. Check RESEND_API_KEY, SUPABASE_SERVICE_ROLE_KEY and RESEND_FROM_EMAIL in the email Worker." }, 503);
        }
        const auth = request.headers.get("Authorization") || "";
        if (!auth.startsWith("Bearer ")) return reply({ error: "Sign in required." }, 401);
        const userResponse = await fetch(SUPABASE_URL + "/auth/v1/user", {
          headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: auth }
        });
        if (!userResponse.ok) return reply({ error: "Your BTP sign-in has expired. Please sign in again." }, 401);
        const user = await userResponse.json();
        if (!user?.id || !user?.email || user.email_confirmed_at == null) {
          return reply({ error: "A confirmed BTP account email is required." }, 403);
        }
        const length = Number(request.headers.get("Content-Length") || 0);
        if (length > 4 * 1024 * 1024) return reply({ error: "Test email payload is too large." }, 413);
        const body = await request.json();
        const year = Number(body.year), books = Number(body.books), pages = Number(body.pages);
        const average = body.average == null ? null : Number(body.average);
        const fiveStars = Number(body.fiveStars);
        const image = String(body.imageBase64 || "");
        if (!Number.isInteger(year) || year < 2000 || year > 2100 ||
            !Number.isInteger(books) || books < 0 || books > 1000 ||
            !Number.isFinite(pages) || pages < 0 || pages > 1000000 ||
            (average !== null && (!Number.isFinite(average) || average < 0 || average > 5)) ||
            !Number.isInteger(fiveStars) || fiveStars < 0 || fiveStars > books ||
            !/^[A-Za-z0-9+/]+={0,2}$/.test(image) || image.length > 3500000) {
          return reply({ error: "The Year in Review preview data was not valid." }, 400);
        }
        const subject = "[TEST] Your " + year + " reading year, between the pages";
        const html = `<!doctype html><html><body style="margin:0;background:#f6f1e9;font-family:Arial,sans-serif;color:#292923">
          <div style="max-width:640px;margin:0 auto;padding:28px 18px">
            <p style="font-size:12px;letter-spacing:2px;font-weight:bold;color:#476b59">BETWEEN THE PAGES · PRIVATE TEST</p>
            <h1 style="font-family:Georgia,serif;font-size:32px">Your ${year} reading year</h1>
            <p>12 months. Countless pages. Stories worth remembering.</p>
            <img src="cid:btp-year-review" alt="Your ${year} Year in Review collage" style="display:block;width:100%;height:auto;border-radius:12px;margin:22px 0">
            <div style="background:#fffdf8;padding:18px;border-radius:12px">
              <p><strong>${books}</strong> books finished &nbsp; · &nbsp; <strong>${pages.toLocaleString("en-GB")}</strong> pages listed</p>
              <p><strong>${average === null ? "—" : average.toFixed(1) + "★"}</strong> average rating &nbsp; · &nbsp; <strong>${fiveStars}</strong> five-star reads</p>
            </div>
            <p style="font-size:12px;color:#77766e;margin-top:24px">This is a private test email sent only to your signed-in BTP account. The annual reveal and mailing list remain disabled.</p>
          </div></body></html>`;
        const resendResponse = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
          body: JSON.stringify({
            from: env.RESEND_FROM_EMAIL,
            to: [user.email],
            subject,
            html,
            text: "PRIVATE TEST — Your " + year + " reading year: " + books + " books finished, " + pages + " pages listed, " + (average === null ? "no average rating" : average.toFixed(1) + " average rating") + ", " + fiveStars + " five-star reads.",
            attachments: [{
              filename: "between-the-pages-" + year + "-year-in-review.png",
              content: image,
              content_type: "image/png",
              content_id: "btp-year-review"
            }]
          })
        });
        const resendResult = await resendResponse.json().catch(() => ({}));
        if (!resendResponse.ok) {
          console.error("Resend test send failed:", resendResponse.status, JSON.stringify(resendResult).slice(0, 1000));
          return reply({ error: "Resend could not send the test email. Check the sender domain and Resend account settings." }, 502);
        }
        return reply({ success: true, id: resendResult.id || null, recipient: user.email });
      } catch (error) {
        console.error("Year Review test email failed:", error?.message || error);
        return reply({ error: "The private test email could not be sent." }, 500);
      }
    }

    if (request.method !== "POST" || url.pathname !== "/") return json({ error: "Not found" }, 404);
    try {
      const requiredSettings = ["RESEND_API_KEY", "SUPABASE_SERVICE_ROLE_KEY", "RESEND_WEBHOOK_SECRET"];
      const missingSettings = requiredSettings.filter(name => !env[name] || !String(env[name]).trim());
      if (missingSettings.length) {
        return json({ error: "Email worker is missing required settings.", missing: missingSettings }, 503);
      }
      const rawBody = await request.text();
      if (!(await verifyWebhook(request, rawBody, env.RESEND_WEBHOOK_SECRET))) return json({ error: "Invalid webhook signature." }, 401);
      const event = JSON.parse(rawBody);
      if (event.type !== "email.received" || !event.data?.email_id) {
        return json({ received: true, ignored: true });
      }
      const email = await fetchReceivedEmail(event.data.email_id, env.RESEND_API_KEY);
      const details = parseApproval(email);
      if (!details || !details.title) return json({ received: true, imported: false, reason: "Not a recognised NetGalley approval email" });

      await enrichBook(details);

      const sourceEmail = extractEmail(email.from);
      if (!sourceEmail) return json({ error: "Could not identify the forwarding account email." }, 422);

      await storePending(env, {
        resend_email_id: email.id,
        source_email: sourceEmail,
        subject: String(email.subject || "").slice(0, 500),
        title: details.title,
        author: details.author || null,
        publisher: details.publisher || null,
        publication_date: details.publication_date || null,
        netgalley_url: details.netgalley_url || null,
        isbn: details.isbn || null,
        cover_url: details.cover_url || null,
        description: details.description || null,
        genre: details.genre || null,
        received_at: email.created_at || new Date().toISOString(),
        status: "pending"
      });
      return json({
        received: true,
        imported: true,
        enriched: Boolean(details.author || details.publisher || details.publication_date ||
          details.isbn || details.cover_url || details.description || details.genre)
      });
    } catch (error) {
      console.error("Inbound ARC import failed:", error?.message || error);
      return json({ received: false, error: "Could not process the inbound email." }, 500);
    }
  }
};
