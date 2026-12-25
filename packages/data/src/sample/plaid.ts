/** Plaid's answers: made-up bank accounts and what went through them, for an app that shows someone's banks. */
type Obj = Record<string, unknown>;

const BANKS = [
  { id: "ins_1", name: "Harbor Bank", color: "#1f5fbf", account: "Everyday Checking", kind: "checking", balance: 4280.55, mask: "2041" }, // allow-raw-hex: a made-up bank
  { id: "ins_2", name: "Northfield Credit Union", color: "#2f7d4f", account: "Rainy Day Savings", kind: "savings", balance: 12_940.1, mask: "7718" }, // allow-raw-hex: a made-up bank
  { id: "ins_3", name: "Lumen Bank", color: "#7a4fbf", account: "Shared Checking", kind: "checking", balance: 1865.32, mask: "5590" }, // allow-raw-hex: a made-up bank
];
const SPENT: Array<[string, number, string, string]> = [
  ["Corner Grocery", 64.2, "Food and Drink", "in store"],
  ["City Transit", 2.75, "Travel", "in store"],
  ["Paper & Pine Books", 31.4, "Shops", "online"],
  ["Payroll", -2450, "Transfer", "other"],
  ["Blue Kettle Cafe", 7.85, "Food and Drink", "in store"],
  ["Hillside Power", 88.13, "Service", "online"],
  ["Rent", 1350, "Payment", "other"],
  ["Lantern Cinema", 24, "Recreation", "online"],
  ["Orchard Pharmacy", 18.6, "Shops", "in store"],
  ["Refund, Paper & Pine", -12.5, "Shops", "online"],
];

/** @param said the request's body, whose token says which bank it is about */
export function plaid(path: string, said: string, now: number): Obj {
  let asked: Obj = {};
  try {
    asked = JSON.parse(said) as Obj;
  } catch {
    // Asked with nothing.
  }
  const token = String(asked.access_token ?? "");
  const bank = BANKS.find((b) => b.id === asked.institution_id) ?? BANKS[[...token].reduce((n, c) => n + c.charCodeAt(0), 0) % BANKS.length]!;
  const id = `acc_${bank.id}`;
  const account = {
    account_id: id,
    name: bank.account,
    official_name: `${bank.name} ${bank.account}`,
    mask: bank.mask,
    type: "depository",
    subtype: bank.kind,
    balances: { available: bank.balance, current: bank.balance, limit: null, iso_currency_code: "USD", unofficial_currency_code: null },
  };
  const item = { item_id: `item_${bank.id}`, institution_id: bank.id, available_products: [], billed_products: ["transactions"], error: null, webhook: null };
  const institution = {
    institution_id: bank.id,
    name: bank.name,
    primary_color: bank.color,
    logo: null,
    url: null,
    country_codes: ["US"],
    products: ["auth", "transactions"],
    routing_numbers: [],
    oauth: false,
  };
  const transactions = SPENT.map(([name, amount, category, channel], i) => {
    const date = new Date(now - (1 + i * 3) * 86_400_000).toISOString().slice(0, 10);
    return {
      transaction_id: `tx_${bank.id}_${i + 1}`,
      account_id: id,
      name,
      merchant_name: name,
      amount,
      date,
      authorized_date: date,
      datetime: null,
      pending: i === 0,
      payment_channel: channel,
      category: [category],
      personal_finance_category: { primary: category.toUpperCase().replace(/ /g, "_"), detailed: category },
      iso_currency_code: "USD",
      logo_url: null,
      location: {},
    };
  });
  const known: Record<string, Obj> = {
    "/accounts/get": { accounts: [account], item },
    "/accounts/balance/get": { accounts: [account], item },
    "/auth/get": { accounts: [account], item, numbers: { ach: [], eft: [], international: [], bacs: [] } },
    "/item/get": { item, status: {} },
    "/transactions/sync": { added: transactions, modified: [], removed: [], next_cursor: "end", has_more: false, accounts: [account] },
    "/transactions/get": { accounts: [account], transactions, total_transactions: transactions.length, item },
    "/institutions/get_by_id": { institution },
    "/institutions/get": { institutions: [institution], total: 1 },
    "/link/token/create": { link_token: "link-sandbox-sample", expiration: new Date(now + 3_600_000).toISOString() },
    "/item/public_token/exchange": { access_token: "sample", item_id: item.item_id },
    "/processor/token/create": { processor_token: "sample" },
  };
  return { ...known[path], request_id: "sample" };
}
