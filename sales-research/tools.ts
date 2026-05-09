import type Anthropic from "@anthropic-ai/sdk";

// ─── ZoomInfo ────────────────────────────────────────────────────────────────

const ZI_BASE = "https://api.zoominfo.com";
let _ziJwt: string | null = null;
let _ziJwtExpiry = 0;

async function getZiJwt(): Promise<string> {
  if (_ziJwt && Date.now() < _ziJwtExpiry) return _ziJwt;

  const apiKey = process.env.ZOOMINFO_API_KEY;
  if (apiKey) {
    _ziJwt = apiKey;
    _ziJwtExpiry = Date.now() + 3_600_000;
    return _ziJwt;
  }

  const username = process.env.ZOOMINFO_USERNAME;
  const password = process.env.ZOOMINFO_PASSWORD;
  if (!username || !password) {
    throw new Error(
      "ZoomInfo credentials not configured. Set ZOOMINFO_API_KEY or ZOOMINFO_USERNAME + ZOOMINFO_PASSWORD."
    );
  }

  const resp = await fetch(`${ZI_BASE}/authenticate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  if (!resp.ok) throw new Error(`ZoomInfo auth failed: ${resp.status} ${await resp.text()}`);

  const data = (await resp.json()) as { jwt: string };
  _ziJwt = data.jwt;
  _ziJwtExpiry = Date.now() + 3_600_000;
  return _ziJwt;
}

async function ziPost(endpoint: string, body: unknown): Promise<string> {
  const jwt = await getZiJwt();
  const resp = await fetch(`${ZI_BASE}${endpoint}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${jwt}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!resp.ok) throw new Error(`ZoomInfo ${endpoint} error ${resp.status}: ${await resp.text()}`);
  return JSON.stringify(await resp.json(), null, 2);
}

async function ziCompanyEnrich(input: Record<string, unknown>): Promise<string> {
  const match: Record<string, string> = { name: String(input.company_name) };
  if (input.domain) match.website = String(input.domain);
  return ziPost("/enrich/company", {
    matchCompanyInput: [match],
    outputFields: [
      "id", "name", "website", "revenue", "employees", "industry", "subIndustry",
      "hqAddress.city", "hqAddress.state", "hqAddress.country",
      "technologies", "fundingAmount", "fundingDate", "fundingType", "investors",
      "founded", "description", "sicCode", "naicsCode", "ticker",
    ],
  });
}

async function ziContactSearch(input: Record<string, unknown>): Promise<string> {
  const body: Record<string, unknown> = {
    rpp: 25,
    page: 1,
    requiredFields: ["email"],
    sortBy: "relevance",
    companyName: [String(input.company_name)],
    outputFields: [
      "id", "firstName", "lastName", "email", "phone", "directPhone",
      "title", "department", "managementLevel", "seniority",
      "jobFunction", "companyName", "linkedInUrl",
    ],
  };
  if (input.titles) body.jobTitle = input.titles;
  if (input.departments) body.jobDepartment = input.departments;
  if (input.management_levels) body.managementLevel = input.management_levels;
  return ziPost("/search/contact", body);
}

async function ziContactEnrich(input: Record<string, unknown>): Promise<string> {
  return ziPost("/enrich/contact", {
    matchContactInput: [{
      firstName: String(input.first_name),
      lastName: String(input.last_name),
      companyName: String(input.company_name),
    }],
    outputFields: [
      "id", "firstName", "lastName", "email", "phone", "directPhone",
      "title", "department", "seniority", "managementLevel",
      "jobFunction", "companyName", "linkedInUrl",
    ],
  });
}

async function ziIntentSignals(input: Record<string, unknown>): Promise<string> {
  const topics = (input.topics as string[]) ?? [
    "DevOps", "Kubernetes", "Terraform", "Infrastructure Automation",
    "Site Reliability Engineering", "Incident Management", "Cloud Migration",
    "Infrastructure as Code", "Platform Engineering",
  ];
  return ziPost("/enrich/intent", {
    matchCompanyInput: [{ name: String(input.company_name) }],
    topics,
  });
}

async function ziNewsAndScoops(input: Record<string, unknown>): Promise<string> {
  const company = String(input.company_name);
  const matchInput = [{ name: company }];

  const [newsResp, scoopsResp] = await Promise.allSettled([
    ziPost("/enrich/news", { matchCompanyInput: matchInput, limit: 8 }),
    ziPost("/enrich/scoops", { matchCompanyInput: matchInput, limit: 8 }),
  ]);

  return JSON.stringify(
    {
      news: newsResp.status === "fulfilled" ? JSON.parse(newsResp.value) : { error: newsResp.reason?.message },
      scoops: scoopsResp.status === "fulfilled" ? JSON.parse(scoopsResp.value) : { error: scoopsResp.reason?.message },
    },
    null,
    2
  );
}

// ─── Apollo ──────────────────────────────────────────────────────────────────

const APOLLO_BASE = "https://api.apollo.io/api/v1";

function apolloHeaders(): Record<string, string> {
  const key = process.env.APOLLO_API_KEY;
  if (!key) throw new Error("APOLLO_API_KEY not configured.");
  return {
    "Content-Type": "application/json",
    "x-api-key": key,
    "Cache-Control": "no-cache",
  };
}

async function apolloPost(endpoint: string, body: unknown): Promise<string> {
  const resp = await fetch(`${APOLLO_BASE}${endpoint}`, {
    method: "POST",
    headers: apolloHeaders(),
    body: JSON.stringify(body),
  });
  if (!resp.ok) throw new Error(`Apollo ${endpoint} error ${resp.status}: ${await resp.text()}`);
  return JSON.stringify(await resp.json(), null, 2);
}

async function apolloCompanyEnrich(input: Record<string, unknown>): Promise<string> {
  const body: Record<string, string> = {};
  if (input.domain) body.domain = String(input.domain);
  if (input.company_name) body.organization_name = String(input.company_name);
  return apolloPost("/organizations/enrich", body);
}

async function apolloPeopleSearch(input: Record<string, unknown>): Promise<string> {
  const body: Record<string, unknown> = { page: 1, per_page: 25 };
  if (input.domain) body.organization_domains = [String(input.domain)];
  if (input.company_name) body.organization_names = [String(input.company_name)];
  if (input.titles) body.person_titles = input.titles;
  if (input.departments) body.person_departments = input.departments;
  return apolloPost("/mixed_people/search", body);
}

async function apolloContactEnrich(input: Record<string, unknown>): Promise<string> {
  const body: Record<string, string> = {
    first_name: String(input.first_name),
    last_name: String(input.last_name),
  };
  if (input.company_name) body.organization_name = String(input.company_name);
  if (input.domain) body.domain = String(input.domain);
  if (input.email) body.email = String(input.email);
  return apolloPost("/people/match", body);
}

// ─── HubSpot ─────────────────────────────────────────────────────────────────

const HS_BASE = "https://api.hubapi.com";

function hsHeaders(): Record<string, string> {
  const token = process.env.HUBSPOT_ACCESS_TOKEN;
  if (!token) throw new Error("HUBSPOT_ACCESS_TOKEN not configured.");
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
}

async function hsPost(endpoint: string, body: unknown): Promise<string> {
  const resp = await fetch(`${HS_BASE}${endpoint}`, {
    method: "POST",
    headers: hsHeaders(),
    body: JSON.stringify(body),
  });
  if (!resp.ok) throw new Error(`HubSpot ${endpoint} error ${resp.status}: ${await resp.text()}`);
  return JSON.stringify(await resp.json(), null, 2);
}

async function hsAccountLookup(input: Record<string, unknown>): Promise<string> {
  const filters: Record<string, string>[] = [
    { propertyName: "name", operator: "CONTAINS_TOKEN", value: String(input.company_name) },
  ];
  if (input.domain) {
    filters.push({ propertyName: "domain", operator: "CONTAINS_TOKEN", value: String(input.domain) });
  }
  return hsPost("/crm/v3/objects/companies/search", {
    filterGroups: [{ filters: [filters[0]] }], // primary: name
    properties: [
      "name", "domain", "industry", "numberofemployees", "annualrevenue",
      "hs_lead_status", "lifecyclestage", "hubspot_owner_id",
      "description", "city", "state", "country",
      "createdate", "hs_lastmodifieddate", "notes_last_contacted",
    ],
    limit: 5,
  });
}

async function hsContactLookup(input: Record<string, unknown>): Promise<string> {
  const filters: Record<string, string>[] = [];
  if (input.email) {
    filters.push({ propertyName: "email", operator: "EQ", value: String(input.email) });
  } else {
    if (input.first_name) filters.push({ propertyName: "firstname", operator: "EQ", value: String(input.first_name) });
    if (input.last_name) filters.push({ propertyName: "lastname", operator: "EQ", value: String(input.last_name) });
  }
  if (filters.length === 0) return JSON.stringify({ error: "Provide first_name, last_name, or email." });

  return hsPost("/crm/v3/objects/contacts/search", {
    filterGroups: [{ filters }],
    properties: [
      "firstname", "lastname", "email", "jobtitle", "company",
      "hs_lead_status", "lifecyclestage", "hubspot_owner_id",
      "notes_last_contacted", "num_contacted_notes", "createdate",
    ],
    limit: 5,
  });
}

// ─── Web search / fetch ──────────────────────────────────────────────────────

async function webSearch(input: Record<string, unknown>): Promise<string> {
  const query = String(input.query);
  const count = Math.min(Number(input.count ?? 10), 20);
  const apiKey = process.env.BRAVE_SEARCH_API_KEY;

  if (!apiKey) {
    return JSON.stringify({
      error: "BRAVE_SEARCH_API_KEY not set",
      message: "Web search unavailable. Relying on ZoomInfo, Apollo, and HubSpot data only.",
    });
  }

  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`;
  const resp = await fetch(url, {
    headers: { Accept: "application/json", "X-Subscription-Token": apiKey },
  });
  if (!resp.ok) throw new Error(`Brave Search error ${resp.status}: ${await resp.text()}`);

  const data = (await resp.json()) as {
    web?: { results: Array<{ title: string; url: string; description: string }> };
  };
  const results = (data.web?.results ?? []).map((r) => ({
    title: r.title,
    url: r.url,
    snippet: r.description,
  }));
  return JSON.stringify({ query, results }, null, 2);
}

async function webFetch(input: Record<string, unknown>): Promise<string> {
  const url = String(input.url);
  const maxChars = Number(input.max_chars ?? 5000);
  const resp = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; SalesResearch/1.0)" },
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status} fetching ${url}`);

  let text = await resp.text();
  const ct = resp.headers.get("content-type") ?? "";
  if (ct.includes("text/html")) {
    text = text
      .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }
  return text.slice(0, maxChars);
}

// ─── Tool definitions ─────────────────────────────────────────────────────────

export const TOOL_DEFINITIONS: Anthropic.Tool[] = [
  {
    name: "hubspot_account_lookup",
    description:
      "Look up a company in HubSpot CRM. Returns deal stage, lifecycle, owner, and prior activity. ALWAYS call this first before external enrichment.",
    input_schema: {
      type: "object",
      properties: {
        company_name: { type: "string" },
        domain: { type: "string" },
      },
      required: ["company_name"],
    },
  },
  {
    name: "hubspot_contact_lookup",
    description: "Look up a specific contact in HubSpot CRM — prior interactions, lead status, assigned owner.",
    input_schema: {
      type: "object",
      properties: {
        first_name: { type: "string" },
        last_name: { type: "string" },
        email: { type: "string" },
        company_name: { type: "string" },
      },
    },
  },
  {
    name: "zoominfo_company_enrich",
    description:
      "Full company profile from ZoomInfo: revenue, employee count, industry, HQ, tech stack/technographics, and funding. Primary source for company data.",
    input_schema: {
      type: "object",
      properties: {
        company_name: { type: "string" },
        domain: { type: "string", description: "Company website domain (e.g. autodesk.com)" },
      },
      required: ["company_name"],
    },
  },
  {
    name: "zoominfo_contact_search",
    description:
      "Search for contacts at a company by title, department, or management level. Use to build org charts and find Platform Eng, SRE, DevOps, CTO-office leaders. Call twice: once for IaC/Platform Eng roles, once for SRE/Aiden roles.",
    input_schema: {
      type: "object",
      properties: {
        company_name: { type: "string" },
        titles: {
          type: "array",
          items: { type: "string" },
          description: "Job title keywords, e.g. ['VP SRE', 'Director Platform Engineering', 'Principal SRE']",
        },
        departments: {
          type: "array",
          items: { type: "string" },
          description: "Department filters, e.g. ['Engineering', 'IT', 'DevOps']",
        },
        management_levels: {
          type: "array",
          items: { type: "string" },
          description: "Seniority: 'C-Level', 'VP-Level', 'Director-Level', 'Manager', 'Individual Contributor'",
        },
      },
      required: ["company_name"],
    },
  },
  {
    name: "zoominfo_contact_enrich",
    description: "Deep profile for a specific named contact: email, phone, title, department, LinkedIn, seniority.",
    input_schema: {
      type: "object",
      properties: {
        first_name: { type: "string" },
        last_name: { type: "string" },
        company_name: { type: "string" },
      },
      required: ["first_name", "last_name", "company_name"],
    },
  },
  {
    name: "zoominfo_intent_signals",
    description:
      "Buying intent data — which research topics the company is actively consuming. Key topics: DevOps, Kubernetes, Terraform, Infrastructure Automation, SRE, Incident Management, Cloud Migration.",
    input_schema: {
      type: "object",
      properties: {
        company_name: { type: "string" },
        topics: {
          type: "array",
          items: { type: "string" },
          description: "Intent topics to check. Omit to use StackGen defaults.",
        },
      },
      required: ["company_name"],
    },
  },
  {
    name: "zoominfo_news_and_scoops",
    description:
      "Recent company news and business intelligence scoops: funding events, executive changes, new initiatives, partnerships, tech purchases.",
    input_schema: {
      type: "object",
      properties: {
        company_name: { type: "string" },
      },
      required: ["company_name"],
    },
  },
  {
    name: "apollo_company_enrich",
    description:
      "Company enrichment from Apollo.io — cross-references and fills gaps in tech stack, employee count, funding vs ZoomInfo.",
    input_schema: {
      type: "object",
      properties: {
        company_name: { type: "string" },
        domain: { type: "string" },
      },
    },
  },
  {
    name: "apollo_people_search",
    description:
      "Find people at a company on Apollo.io by title or department. Complements ZoomInfo contact search — use to cross-reference and surface contacts ZoomInfo may have missed.",
    input_schema: {
      type: "object",
      properties: {
        company_name: { type: "string" },
        domain: { type: "string" },
        titles: { type: "array", items: { type: "string" } },
        departments: { type: "array", items: { type: "string" } },
      },
    },
  },
  {
    name: "apollo_contact_enrich",
    description: "Enrich a specific contact via Apollo people match — LinkedIn, email, current role, company.",
    input_schema: {
      type: "object",
      properties: {
        first_name: { type: "string" },
        last_name: { type: "string" },
        company_name: { type: "string" },
        domain: { type: "string" },
        email: { type: "string" },
      },
      required: ["first_name", "last_name"],
    },
  },
  {
    name: "web_search",
    description:
      "Search the web for recent news, job postings, press releases, and public information. Use for: recent funding (Crunchbase), job postings that reveal initiatives and pain signals, executive news, product announcements. Requires BRAVE_SEARCH_API_KEY.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string" },
        count: { type: "number", description: "Results to return (default 10, max 20)" },
      },
      required: ["query"],
    },
  },
  {
    name: "web_fetch",
    description:
      "Fetch and read the content of a specific URL. Use to read job postings, press releases, or company blog posts found via web_search.",
    input_schema: {
      type: "object",
      properties: {
        url: { type: "string" },
        max_chars: { type: "number", description: "Maximum characters to return (default 5000)" },
      },
      required: ["url"],
    },
  },
] as Anthropic.Tool[];

// ─── Dispatcher ───────────────────────────────────────────────────────────────

export async function dispatchTool(name: string, input: Record<string, unknown>): Promise<string> {
  try {
    switch (name) {
      case "hubspot_account_lookup":   return await hsAccountLookup(input);
      case "hubspot_contact_lookup":   return await hsContactLookup(input);
      case "zoominfo_company_enrich":  return await ziCompanyEnrich(input);
      case "zoominfo_contact_search":  return await ziContactSearch(input);
      case "zoominfo_contact_enrich":  return await ziContactEnrich(input);
      case "zoominfo_intent_signals":  return await ziIntentSignals(input);
      case "zoominfo_news_and_scoops": return await ziNewsAndScoops(input);
      case "apollo_company_enrich":    return await apolloCompanyEnrich(input);
      case "apollo_people_search":     return await apolloPeopleSearch(input);
      case "apollo_contact_enrich":    return await apolloContactEnrich(input);
      case "web_search":               return await webSearch(input);
      case "web_fetch":                return await webFetch(input);
      default: return JSON.stringify({ error: `Unknown tool: ${name}` });
    }
  } catch (err) {
    return JSON.stringify({
      error: err instanceof Error ? err.message : String(err),
      tool: name,
      input,
    });
  }
}
