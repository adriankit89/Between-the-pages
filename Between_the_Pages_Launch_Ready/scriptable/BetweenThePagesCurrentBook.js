// Between the Pages — Scriptable "Current Book" widget
// First run this script inside Scriptable (not from the widget) to connect.
// It stores only a Supabase refresh token in Scriptable Keychain; never stores your password.

const SUPABASE_URL = "https://vhuzxjzijliwfogvjacc.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_mOfPT8PmG4ep444ikNUkKQ_DJLfX2TS";
const BACKUP_URL = "https://between-the-pages.akitajewski.workers.dev/backup";
const APP_URL = "https://5ac11895.between-the-pages-c26.pages.dev/";
const TOKEN_KEY = "btp_scriptable_refresh_token";
const SCRIPTABLE_RUN_URL = "scriptable:///run?scriptName=Between%20the%20Pages";

async function requestJSON(url, method, body, bearer) {
  const req = new Request(url);
  req.method = method || "GET";
  req.timeoutInterval = 25;
  req.headers = {
    "apikey": SUPABASE_PUBLISHABLE_KEY,
    "Accept": "application/json",
    ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    ...(bearer ? { "Authorization": "Bearer " + bearer } : {})
  };
  if (body !== undefined) req.body = JSON.stringify(body);

  const raw = await req.loadString();
  let result;
  try {
    result = JSON.parse(raw);
  } catch (_) {
    throw new Error("The server returned an unreadable response (HTTP " +
      (req.response ? req.response.statusCode : "unknown") + ").");
  }
  if (req.response && req.response.statusCode >= 400) {
    const detail = result.msg || result.message || result.error_description ||
      result.error || "Request rejected";
    throw new Error("Sign-in failed (HTTP " + req.response.statusCode + "): " + detail);
  }
  return result;
}

async function signInAndStoreToken() {
  const alert = new Alert();
  alert.title = "Connect Between the Pages";
  alert.message = "Sign in with the same account you use in Between the Pages. Your password is used only to sign in and is not saved.";
  alert.addTextField("Email address");
  alert.addSecureTextField("Password");
  alert.addAction("Sign in");
  alert.addCancelAction("Cancel");
  const choice = await alert.present();
  if (choice !== 0) return null;

  const email = alert.textFieldValue(0).trim();
  const password = alert.textFieldValue(1);
  if (!email || !password) throw new Error("Enter your email address and password.");

  const result = await requestJSON(
    SUPABASE_URL + "/auth/v1/token?grant_type=password",
    "POST",
    { email, password }
  );
  if (!result.refresh_token) {
    const detail = result.msg || result.message || result.error_description || result.error;
    throw new Error(detail ? "Supabase sign-in response: " + detail : "Supabase signed in but returned no refresh token. Check the Supabase Auth response settings.");
  }
  Keychain.set(TOKEN_KEY, result.refresh_token);
  return result;
}

async function getSession() {
  if (!Keychain.contains(TOKEN_KEY)) {
    if (config.runsInWidget) return null;
    return await signInAndStoreToken();
  }
  try {
    const result = await requestJSON(
      SUPABASE_URL + "/auth/v1/token?grant_type=refresh_token",
      "POST",
      { refresh_token: Keychain.get(TOKEN_KEY) }
    );
    if (!result.refresh_token || !result.access_token) throw new Error("Session refresh failed.");
    Keychain.set(TOKEN_KEY, result.refresh_token);
    return result;
  } catch (error) {
    Keychain.remove(TOKEN_KEY);
    if (config.runsInWidget) throw new Error("Please open Scriptable and run this script to sign in again.");
    return await signInAndStoreToken();
  }
}

function addText(stack, value, font, color) {
  const t = stack.addText(value);
  t.font = font;
  t.textColor = color;
  t.lineLimit = 2;
  return t;
}

async function makeWidget() {
  const widget = new ListWidget();
  widget.backgroundColor = new Color("#f7f4ed");
  widget.setPadding(12, 12, 12, 12);
  widget.refreshAfterDate = new Date(Date.now() + 60 * 60 * 1000);

  const header = widget.addStack();
  header.centerAlignContent();
  const brand = header.addText("BETWEEN THE PAGES");
  brand.font = Font.semiboldSystemFont(8);
  brand.textColor = new Color("#315f4d");
  header.addSpacer();

  widget.addSpacer(8);

  let session;
  try {
    session = await getSession();
    if (!session) {
      addText(widget, "Connect your account", Font.semiboldSystemFont(14), new Color("#242823"));
      widget.addSpacer(4);
      addText(widget, "Open Scriptable and run this script once to sign in.", Font.systemFont(10), new Color("#657067"));
      widget.url = SCRIPTABLE_RUN_URL;
      return widget;
    }

    const result = await requestJSON(BACKUP_URL, "GET", undefined, session.access_token);
    const backup = result.backup;
    if (!backup || !Array.isArray(backup.books)) throw new Error("No valid cloud backup was found. Open Between the Pages and back up this device first.");

    const reading = backup.books.filter(book => book && book.status === "reading");
    const arcReading = reading.filter(book => book.isPreRelease || book.arcEntry || book.netgalleyUrl || book.arcProvider || (book.publicationDate && book.publicationDate > new Date().toISOString().slice(0, 10)));
    const book = arcReading[0] || reading[0];

    if (!book) {
      addText(widget, "No book in progress", Font.semiboldSystemFont(14), new Color("#242823"));
      widget.addSpacer(4);
      addText(widget, "Your currently-reading shelf is empty.", Font.systemFont(10), new Color("#657067"));
      widget.url = APP_URL;
      return widget;
    }

    const row = widget.addStack();
    row.centerAlignContent();
    const coverURL = backup.coverCache && backup.coverCache[book.id];
    if (coverURL && /^https:\/\//i.test(coverURL)) {
      try {
        const coverReq = new Request(coverURL);
        coverReq.timeoutInterval = 12;
        const cover = await coverReq.loadImage();
        const image = row.addImage(cover);
        image.imageSize = new Size(43, 63);
        image.cornerRadius = 4;
      } catch (_) {
        addText(row, "📖", Font.systemFont(27), new Color("#315f4d"));
      }
    } else {
      addText(row, "📖", Font.systemFont(27), new Color("#315f4d"));
    }

    row.addSpacer(9);
    const details = row.addStack();
    details.layoutVertically();
    details.addSpacer();
    addText(details, book.title || "Untitled book", Font.semiboldSystemFont(12), new Color("#242823"));
    if (book.author) addText(details, book.author, Font.systemFont(9), new Color("#657067"));
    details.addSpacer(4);
    const status = details.addText("CURRENTLY READING");
    status.font = Font.semiboldSystemFont(7);
    status.textColor = new Color("#315f4d");
    details.addSpacer();

    widget.addSpacer(7);
    const footer = widget.addStack();
    footer.centerAlignContent();
    const action = footer.addText("✓  Tap to mark finished");
    action.font = Font.semiboldSystemFont(9);
    action.textColor = new Color("#315f4d");

    // Tapping the widget opens the app. The app shows its own confirmation
    // before changing the local library and triggering the normal cloud backup.
    widget.url = APP_URL + "?widgetFinish=" + encodeURIComponent(String(book.id));
  } catch (error) {
    addText(widget, "Between the Pages", Font.semiboldSystemFont(13), new Color("#242823"));
    widget.addSpacer(4);
    addText(widget, error.message || "Could not load your current book.", Font.systemFont(9), new Color("#8c3d3b"));
    widget.url = APP_URL;
  }
  return widget;
}

const widget = await makeWidget();
if (config.runsInWidget) {
  Script.setWidget(widget);
} else {
  await widget.presentSmall();
}
Script.complete();
