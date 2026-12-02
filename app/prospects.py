"""Find the buyers for a product line: which military offices buy it, who sells it to them now, and
which of those contracts end soon. Built for someone selling kits and equipment to the military.

Everything comes live from USAspending (any contract size, so the many small orders count too) and
is kept for a day. The office that placed a contract is read from its contract number: a Defense
contract number starts with the six-character code of the office that wrote it (W912CH... is an
Army office in Michigan). Office names come from award pages already in the database, and the few
still missing are read from one award page each.
"""
import logging
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta

from . import db, queries as Q
from . import usaspending as api

log = logging.getLogger("prospects")

# Product groups a kit or equipment seller goes after. Each is a set of federal product codes (PSC).
FAMILIES = {
    "tools":   ("Tool kits and shop sets", ["5180", "3470", "4910", "4920", "4933", "4940"],
                "Hand-tool kits, machine-shop sets and the specialized repair equipment for vehicles, aircraft and weapons."),
    "medical": ("Medical kits and supplies", ["6545", "6515", "6510"],
                "Field medical kits, surgical instruments and dressings."),
    "soldier": ("Soldier and tactical gear", ["8465", "8470", "8415", "5855", "4240", "6230"],
                "Individual equipment, body armor, special-purpose clothing, night vision, safety and rescue gear, lights."),
    "field":   ("Field shelter, feeding and water", ["8340", "7360", "4610"],
                "Tents, field kitchen sets and water purification."),
    "comms":   ("Radios and test equipment", ["5820", "5895", "6625"],
                "Radios, other communications gear, and electronic test instruments."),
}
MONTHS = (12, 36)
CONTRACT_ROWS = 300            # largest contracts read for the office ranking and the renewal list
MAX_NAME_LOOKUPS = 10          # award pages read per search to name offices the database doesn't know yet
PSC_RE = re.compile(r"^\d{4}$")
OFFICE_RE = re.compile(r"^[A-Z0-9]{6}")


def parse_codes(text):
    """'5180, 6545' -> ['5180', '6545']; None if any code isn't a 4-digit product code."""
    codes = [c for c in re.split(r"[\s,;]+", (text or "").strip()) if c]
    if not codes or len(codes) > 8 or not all(PSC_RE.match(c) for c in codes):
        return None
    return sorted(set(codes))


def psc_filter(codes):
    # USAspending's product-code tree: Product > two-digit group > four-digit code
    return {"require": [["Product", c[:2], c] for c in codes]}


def office_code(piid):
    m = OFFICE_RE.match((piid or "").upper())
    return m.group(0) if m else None


def _known_names(codes):
    if not codes:
        return {}
    rows = db.query("""SELECT code, name FROM office_names WHERE code = ANY(%s)
                       UNION ALL
                       SELECT left(award_id, 6), mode() WITHIN GROUP (ORDER BY awarding_office)
                         FROM awards WHERE left(award_id, 6) = ANY(%s) AND awarding_office IS NOT NULL
                        GROUP BY 1""", (list(codes), list(codes)))
    out = {}
    for r in rows:
        out.setdefault(r["code"], r["name"])
    return out


def _name_offices(offices):
    """Fill in office names, reading one award page for each of the largest offices still unnamed."""
    names = _known_names([o["code"] for o in offices])
    todo = [o for o in offices if o["code"] not in names][:MAX_NAME_LOOKUPS]

    def read(o):
        try:
            return o["code"], api.award_detail(o["sample"], retries=1).get("awarding_office")
        except api.ApiError as exc:
            log.info("office %s: couldn't read its name (%s)", o["code"], exc)
            return o["code"], None

    if todo:
        with ThreadPoolExecutor(max_workers=5) as pool:
            found = [(c, n) for c, n in pool.map(read, todo) if n]
        for code, name in found:
            names[code] = name
            db.execute("""INSERT INTO office_names (code, name) VALUES (%s, %s)
                          ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, fetched_at = now()""", (code, name))
    for o in offices:
        o["name"] = names.get(o["code"])


def _awards_page(f, page):
    return api.parse_awards(api.post("/api/v2/search/spending_by_award/", {
        "filters": f, "fields": api.AWARD_FIELDS, "limit": 100, "page": page,
        "sort": "Award Amount", "order": "desc", "subawards": False}))


def search(family="", codes=None, state="", months=12, today=None):
    """The buyer report for a product family (or a list of product codes), cached for a day."""
    if family:
        label, codes, blurb = FAMILIES[family]
    else:
        label, blurb = "Product codes " + ", ".join(codes), ""
    key = f"prospects|{family or ','.join(codes)}|{state}|{months}"
    hit = Q.lookup_cached(key)
    if hit:
        return hit

    today = today or date.today()
    start = today - timedelta(days=round(months * 30.44))
    f = api.contract_filters(start, today)
    f["psc_codes"] = psc_filter(codes)
    if state:
        f["place_of_performance_locations"] = [{"country": "USA", "state": state}]

    jobs = {
        "count": lambda: api.award_count(f),
        "products": lambda: api.spending_by_category("psc", f, 20),
        "branches": lambda: api.spending_by_category("awarding_subagency", f, 12),
        "sellers": lambda: api.spending_by_category("recipient", f, 15),
        "states": (lambda: api.spending_by_category("state_territory", f, 10)) if not state else (lambda: []),
    }
    pages = range(1, CONTRACT_ROWS // 100 + 1)
    with ThreadPoolExecutor(max_workers=6) as pool:
        futures = {k: pool.submit(fn) for k, fn in jobs.items()}
        page_futures = [pool.submit(_awards_page, f, p) for p in pages]
        got = {k: fut.result() for k, fut in futures.items()}
        rows = []
        for fut in page_futures:
            rows.extend(fut.result())
    rows = list({r["generated_id"]: r for r in rows}.values())
    if rows:
        from . import loader            # keep them so each one opens in the contract drawer
        loader.save_awards(rows)

    # Buying offices, ranked by the value of the contracts they placed
    offices = {}
    for r in rows:
        code = office_code(r["award_id"])
        if not code:
            continue
        o = offices.setdefault(code, {"code": code, "amount": 0.0, "count": 0, "sellers": {}, "branches": {},
                                      "sample": r["generated_id"], "sample_amount": -1})
        amt = float(r["amount"] or 0)
        o["amount"] += amt
        o["count"] += 1
        seller = r["recipient_name"] or "Unknown"
        o["sellers"][seller] = o["sellers"].get(seller, 0) + amt
        b = Q.branch_label(r["awarding_subagency"])
        o["branches"][b] = o["branches"].get(b, 0) + amt
        if amt > o["sample_amount"]:
            o["sample"], o["sample_amount"] = r["generated_id"], amt
    ranked = sorted(offices.values(), key=lambda o: -o["amount"])[:20]
    _name_offices(ranked)
    office_list = []
    for o in ranked:
        top = max(o["sellers"].items(), key=lambda kv: kv[1])
        office_list.append({"code": o["code"], "name": o["name"], "amount": o["amount"], "count": o["count"],
                            "branch": max(o["branches"].items(), key=lambda kv: kv[1])[0],
                            "sellers": len(o["sellers"]), "top_seller": top[0], "top_share": top[1] / o["amount"] if o["amount"] else 0})
    names = {o["code"]: o["name"] for o in office_list}
    names.update({c: n for c, n in _known_names({office_code(r["award_id"]) for r in rows} - set(names)).items()})

    contracts = [{
        "id": r["generated_id"], "award_id": r["award_id"], "office": office_code(r["award_id"]),
        "office_name": names.get(office_code(r["award_id"])), "branch": Q.branch_label(r["awarding_subagency"]),
        "recipient": r["recipient_name"], "description": (r["description"] or "")[:120], "amount": r["amount"],
        "start_date": r["start_date"], "end_date": r["end_date"], "psc": r["psc_code"], "psc_desc": r["psc_desc"],
        "state": r["pop_state"],
    } for r in rows]
    horizon = today + timedelta(days=365)
    ending = sorted((c for c in contracts if c["end_date"] and today <= c["end_date"] <= horizon),
                    key=lambda c: c["end_date"])

    payload = {
        "family": family, "label": label, "blurb": blurb, "codes": codes, "state": state,
        "state_name": Q.STATES.get(state), "months": months, "since": start, "until": today,
        "count": got["count"], "total": sum(p["amount"] for p in got["products"]),
        "products": got["products"],
        "branches": [dict(b, branch=Q.branch_label(b["name"])) for b in got["branches"]],
        "sellers": got["sellers"], "states": got["states"],
        "offices": office_list, "contracts": contracts, "ending": ending[:40],
        "contracts_read": len(rows),
    }
    import json
    payload = json.loads(json.dumps(payload, default=str))
    Q.lookup_save(key, payload)
    return payload


CSV_OFFICES = ["office_code", "office_name", "branch", "contracts", "total_value", "companies_selling",
               "largest_seller", "largest_seller_share"]
CSV_CONTRACTS = ["contract", "office_code", "office_name", "branch", "current_seller", "description", "value",
                 "start_date", "end_date", "product_code", "product", "state", "usaspending_link"]


def csv_rows(payload, kind):
    """(header, rows) for the offices or the contracts in a report."""
    if kind == "offices":
        return CSV_OFFICES, [[o["code"], o["name"] or "", o["branch"], o["count"], round(o["amount"], 2), o["sellers"],
                              o["top_seller"], f"{o['top_share']:.0%}"] for o in payload["offices"]]
    return CSV_CONTRACTS, [[c["award_id"], c["office"] or "", c["office_name"] or "", c["branch"], c["recipient"] or "",
                            c["description"], c["amount"], c["start_date"] or "", c["end_date"] or "", c["psc"] or "",
                            c["psc_desc"] or "", c["state"] or "", f"https://www.usaspending.gov/award/{c['id']}"]
                           for c in payload["contracts"]]
