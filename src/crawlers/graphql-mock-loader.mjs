/**
 * Node --import preload script for local/CI Shopify server testing.
 * Intercepts outbound calls to https://*.myshopify.com/admin/api/<ver>/graphql.json
 * to validate API version + X-Shopify-Access-Token and return realistic Shopify fixtures
 * without requiring live merchant credentials during automated CI crawls.
 */
const origFetch = globalThis.fetch;

globalThis.fetch = async function nfGateInterceptedFetch(input, init = {}) {
  const urlStr = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url || "";
  const match = urlStr.match(/^https:\/\/([^/]+\.myshopify\.com)\/admin\/api\/([^/]+)\/graphql\.json/i);
  if (!match) {
    return origFetch.call(this, input, init);
  }

  const [, shop, apiVersion] = match;
  const headers = new Headers(init?.headers || (typeof input === "object" ? input?.headers : undefined) || {});
  const token = headers.get("x-shopify-access-token") || "";

  if (!token) {
    return new Response(JSON.stringify({ errors: "Missing X-Shopify-Access-Token header" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  }

  if (!/^(202[4-9]-(01|04|07|10)|unstable)$/.test(apiVersion)) {
    return new Response(JSON.stringify({ errors: `Unsupported Shopify API version: ${apiVersion}` }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }

  let bodyText = "";
  if (typeof init?.body === "string") bodyText = init.body;
  else if (init?.body && Buffer.isBuffer(init.body)) bodyText = init.body.toString("utf8");

  let parsed = {};
  try {
    parsed = bodyText ? JSON.parse(bodyText) : {};
  } catch {
    return new Response(JSON.stringify({ errors: "Invalid JSON GraphQL payload" }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }

  const query = String(parsed.query || "");
  if (!query.trim()) {
    return new Response(JSON.stringify({ errors: "Empty GraphQL query" }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }

  // Construct deterministic mock payload satisfying common Admin GraphQL queries across Shopify apps
  const data = {
    shop: {
      id: "gid://shopify/Shop/1001",
      name: "Northfield Review Store",
      email: "review@northfieldsoftware.co.uk",
      myshopifyDomain: shop,
      currencyCode: "EUR",
      primaryDomain: { url: `https://${shop}`, host: shop },
      plan: { displayName: "Developer Preview", partnerDevelopment: true },
    },
    currentAppInstallation: {
      id: "gid://shopify/AppInstallation/2001",
      activeSubscriptions: [
        {
          id: "gid://shopify/AppSubscription/3001",
          name: "Scale",
          status: "ACTIVE",
          test: true,
          lineItems: [
            {
              plan: {
                pricingDetails: {
                  __typename: "AppRecurringPricing",
                  price: { amount: "79.00", currencyCode: "USD" },
                },
              },
            },
          ],
        },
      ],
    },
    products: {
      edges: [
        {
          node: {
            id: "gid://shopify/Product/4001",
            title: "Merino Wool Travel Blazer",
            handle: "merino-wool-travel-blazer",
            status: "ACTIVE",
            productType: "Apparel",
            vendor: "Northfield Atelier",
            featuredImage: { id: "gid://shopify/ProductImage/5001", url: "https://cdn.shopify.com/s/files/1/0001/sample.jpg", altText: "Navy Merino Blazer" },
            images: { edges: [] },
            variants: {
              edges: [
                {
                  node: {
                    id: "gid://shopify/ProductVariant/4101",
                    title: "Default Title",
                    sku: "NF-BLZ-01",
                    price: "189.00",
                    inventoryItem: {
                      id: "gid://shopify/InventoryItem/4201",
                      countryCodeOfOrigin: "IT",
                      harmonizedSystemCode: "620331",
                      measurement: { weight: { value: 0.65, unit: "KILOGRAMS" } },
                    },
                  },
                },
              ],
            },
          },
        },
      ],
      nodes: [],
      pageInfo: { hasNextPage: false, endCursor: null },
    },
    orders: {
      edges: [],
      nodes: [],
      pageInfo: { hasNextPage: false, endCursor: null },
    },
    themes: {
      edges: [{ node: { id: "gid://shopify/OnlineStoreTheme/6001", name: "Dawn", role: "MAIN" } }],
      nodes: [{ id: "gid://shopify/OnlineStoreTheme/6001", name: "Dawn", role: "MAIN" }],
    },
    appSubscriptionCreate: {
      userErrors: [],
      confirmationUrl: `https://${shop}/admin/charges/confirm_recurring`,
      appSubscription: { id: "gid://shopify/AppSubscription/3002", status: "PENDING" },
    },
    metafieldsSet: { metafields: [], userErrors: [] },
    productUpdate: { product: { id: "gid://shopify/Product/4001" }, userErrors: [] },
    fileUpdate: { files: [], userErrors: [] },
  };

  return new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};
