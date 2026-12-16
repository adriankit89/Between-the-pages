
export default {
  async fetch(request, env) {
    const productionOrigin = "https://between-the-pages-c26.pages.dev";
    const origin = request.headers.get("Origin");
    // Allow the production app and HTTPS preview deployments belonging to
    // this exact Cloudflare Pages project. Do not allow lookalike domains.
    const isAllowedOrigin = (value) => {
      if (!value) return false;
      if (value === productionOrigin) return true;
      try {
        const parsed = new URL(value);
        return parsed.origin === value &&
          parsed.protocol === "https:" &&
          parsed.hostname.endsWith(".between-the-pages-c26.pages.dev");
      } catch (_) {
        return false;
      }
    };
    const corsHeaders = () => {
      const headers = {
        "Content-Type": "application/json",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Content-Type"
      };
      if (origin && isAllowedOrigin(origin)) {
        headers["Access-Control-Allow-Origin"] = origin;
        headers["Vary"] = "Origin";
      }
      return headers;
    };

    const respond = (data, status = 200) =>
      new Response(JSON.stringify(data), { status, headers: corsHeaders() });

    if (origin && !isAllowedOrigin(origin)) {
      return new Response(JSON.stringify({ error: "Origin not allowed" }), {
        status: 403,
        headers: { "Content-Type": "application/json" }
      });
    }

    if (request.method === "OPTIONS") {
      if (!origin || !isAllowedOrigin(origin)) {
        return new Response(null, { status: 403 });
      }
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    // Health check
    if (path === "/" && request.method === "GET") {
      return respond({
        status: "ok",
        message: "Between the Pages backup service is running."
      });
    }

    // Authenticate reviewer using Supabase
    async function authenticate() {
      const authHeader = request.headers.get("Authorization");

      if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return null;
      }

      if (!env.SUPABASE_URL) {
        throw new Error("Cloudflare Worker variable SUPABASE_URL is missing. Add your Supabase Project URL to the Worker environment variables.");
      }
      if (!env.SUPABASE_SERVICE_ROLE_KEY) {
        throw new Error("Cloudflare Worker secret SUPABASE_SERVICE_ROLE_KEY is missing.");
      }

      const supabaseUrl = env.SUPABASE_URL.replace(/\/+$/, "");
      const response = await fetch(
        `${supabaseUrl}/auth/v1/user`,
        {
          headers: {
            "apikey": env.SUPABASE_SERVICE_ROLE_KEY,
            "Authorization": authHeader
          }
        }
      );

      if (!response.ok) return null;

      const user = await response.json();
      return user.id ? user : null;
    }

    // Save reviewer backup
    if (path === "/backup" && request.method === "POST") {
      let stage = "authentication";
      try {
        const user = await authenticate();

        if (!user) {
          return respond({ error: "Unauthorised" }, 401);
        }

        stage = "reading backup payload";
        const maxBackupBytes = 25 * 1024 * 1024;
        const contentType = request.headers.get("Content-Type") || "";
        if (!contentType.toLowerCase().includes("application/json")) {
          return respond({ error: "Backup must be sent as JSON" }, 415);
        }
        const declaredLength = Number(request.headers.get("Content-Length") || 0);
        if (declaredLength > maxBackupBytes) {
          return respond({ error: "Backup exceeds the 25 MB limit" }, 413);
        }
        const rawBackup = await request.text();
        const actualLength = new TextEncoder().encode(rawBackup).length;
        if (actualLength > maxBackupBytes) {
          return respond({ error: "Backup exceeds the 25 MB limit" }, 413);
        }
        let backup;
        try {
          backup = JSON.parse(rawBackup);
        } catch (_) {
          return respond({ error: "Backup contains invalid JSON" }, 400);
        }

        if (!backup || typeof backup !== "object" ||
            Array.isArray(backup)) {
          return respond({ error: "Invalid backup data" }, 400);
        }

        const objectKey = `${user.id}/library.json`;
        const backupData = JSON.stringify(backup);

        stage = "writing backup to R2";
        await env.BACKUP_BUCKET.put(objectKey, backupData, {
          httpMetadata: {
            contentType: "application/json"
          }
        });

        // Update Supabase backup record
        stage = "updating Supabase backup metadata";
        const dbResponse = await fetch(
          `${env.SUPABASE_URL.replace(/\/+$/, "")}/rest/v1/user_backups?on_conflict=object_key`,
          {
            method: "POST",
            headers: {
              "apikey": env.SUPABASE_SERVICE_ROLE_KEY,
              "Authorization": `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
              "Content-Type": "application/json",
              "Prefer": "resolution=merge-duplicates,return=minimal"
            },
            body: JSON.stringify({
              user_id: user.id,
              object_key: objectKey,
              backup_name: "Library backup",
              file_size: new TextEncoder().encode(backupData).length,
              updated_at: new Date().toISOString()
            })
          }
        );

        if (!dbResponse.ok) {
          const detail = await dbResponse.text();
          console.error("Backup metadata update failed:", detail);
          return respond({
            error: "Backup saved, but backup metadata could not be updated",
            stage
          }, 500);
        }

        return respond({
          success: true,
          message: "Library backup saved",
          updated_at: new Date().toISOString()
        });

      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        console.error("Backup error at stage " + stage + ":", detail);
        return respond({
          error: "Backup failed",
          stage
        }, 500);
      }
    }

    // Restore reviewer backup
    if (path === "/backup" && request.method === "GET") {
      try {
        const user = await authenticate();

        if (!user) {
          return respond({ error: "Unauthorised" }, 401);
        }

        const objectKey = `${user.id}/library.json`;
        const object = await env.BACKUP_BUCKET.get(objectKey);

        if (!object) {
          return respond({ error: "No backup found" }, 404);
        }

        const backup = await object.json();

        return respond({
          success: true,
          backup
        });

      } catch (error) {
        console.error("Restore error:", error);
        return respond({ error: "Restore failed" }, 500);
      }
    }

    // Private Year in Review preview. Read-only: this endpoint never writes,
    // sends email, changes the backup, or creates a published annual report.
    if (path === "/year-review/preview" && request.method === "GET") {
      try {
        const user = await authenticate();
        if (!user) return respond({ error: "Unauthorised" }, 401);

        const requestedYear = Number(url.searchParams.get("year") || "2026");
        if (!Number.isInteger(requestedYear) || requestedYear < 2000 || requestedYear > 2100) {
          return respond({ error: "Invalid review year" }, 400);
        }

        const objectKey = `${user.id}/library.json`;
        const object = await env.BACKUP_BUCKET.get(objectKey);
        if (!object) return respond({ error: "No cloud backup found" }, 404);

        const backup = await object.json();
        if (!backup || typeof backup !== "object" || Array.isArray(backup) ||
            !Array.isArray(backup.books)) {
          return respond({ error: "The cloud backup is not a recognised Between the Pages library" }, 422);
        }

        return new Response(JSON.stringify({
          success: true,
          previewOnly: true,
          year: requestedYear,
          generatedAt: new Date().toISOString(),
          backupUploadedAt: object.uploaded ? object.uploaded.toISOString() : null,
          backup
        }), {
          status: 200,
          headers: {
            ...corsHeaders(),
            "Cache-Control": "private, no-store, max-age=0"
          }
        });
      } catch (error) {
        console.error("Year in Review preview read failed:", error);
        return respond({ error: "Could not read the private cloud backup for preview" }, 500);
      }
    }

    return respond({ error: "Not found" }, 404);
  }
};
