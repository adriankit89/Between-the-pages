// Archived legacy Netlify email endpoint.
// The active inbound email integration is the Cloudflare Worker in /email-worker.



export default async (req) => {
  if (req.method !== "POST") {
    return new Response(
      JSON.stringify({ status: "ok", message: "Between the Pages email receiver is running." }),
      {
        status: 200,
        headers: { "Content-Type": "application/json" }
      }
    );
  }

  const body = await req.json();

  console.log("Received inbound email:", JSON.stringify(body));

  return new Response(
    JSON.stringify({ received: true }),
    {
      status: 200,
      headers: { "Content-Type": "application/json" }
    }
  );
};
