"""What the dashboard asks the database. Every function returns plain dicts and lists for JSON.

"place" narrows the contract-level answers: "" (the whole US and abroad), a state code ("TX"),
"hr" (Hampton Roads, Virginia) or "abroad" (performed outside the US).
"""
import re
import time
from collections import defaultdict
from datetime import date

from . import db

# Two-digit NAICS sectors, in plain words
SECTORS = {
    "11": "Farming and fishing", "21": "Mining and energy", "22": "Utilities", "23": "Construction",
    "31": "Manufacturing", "32": "Manufacturing", "33": "Manufacturing", "42": "Wholesale supply",
    "44": "Retail", "45": "Retail", "48": "Transportation", "49": "Transportation",
    "51": "Information and telecom", "52": "Finance and insurance", "53": "Real estate and leasing",
    "54": "Engineering and technical services", "55": "Company management",
    "56": "Facilities and support services", "61": "Education and training", "62": "Health care",
    "71": "Arts and recreation", "72": "Lodging and food", "81": "Repair and maintenance",
    "92": "Public administration",
}
BRANCHES = ["Navy", "DLA", "Army", "Air Force", "DISA", "Other DoD"]

STATES = {
    "AL": "Alabama", "AK": "Alaska", "AZ": "Arizona", "AR": "Arkansas", "CA": "California", "CO": "Colorado",
    "CT": "Connecticut", "DE": "Delaware", "DC": "District of Columbia", "FL": "Florida", "GA": "Georgia",
    "HI": "Hawaii", "ID": "Idaho", "IL": "Illinois", "IN": "Indiana", "IA": "Iowa", "KS": "Kansas",
    "KY": "Kentucky", "LA": "Louisiana", "ME": "Maine", "MD": "Maryland", "MA": "Massachusetts",
    "MI": "Michigan", "MN": "Minnesota", "MS": "Mississippi", "MO": "Missouri", "MT": "Montana",
    "NE": "Nebraska", "NV": "Nevada", "NH": "New Hampshire", "NJ": "New Jersey", "NM": "New Mexico",
    "NY": "New York", "NC": "North Carolina", "ND": "North Dakota", "OH": "Ohio", "OK": "Oklahoma",
    "OR": "Oregon", "PA": "Pennsylvania", "RI": "Rhode Island", "SC": "South Carolina", "SD": "South Dakota",
    "TN": "Tennessee", "TX": "Texas", "UT": "Utah", "VT": "Vermont", "VA": "Virginia", "WA": "Washington",
    "WV": "West Virginia", "WI": "Wisconsin", "WY": "Wyoming", "PR": "Puerto Rico", "GU": "Guam",
    "VI": "U.S. Virgin Islands", "AS": "American Samoa", "MP": "Northern Mariana Islands",
}

SET_ASIDES = {
    "NONE": "None", "SBA": "Small business", "SBP": "Small business (partial)", "8A": "8(a) program",
    "8AN": "8(a) sole source", "HZC": "HUBZone", "HZS": "HUBZone sole source", "SDVOSBC": "Service-disabled veteran-owned",
    "SDVOSBS": "Service-disabled veteran-owned, sole source", "WOSB": "Women-owned small business",
    "WOSBSS": "Women-owned, sole source", "EDWOSB": "Economically disadvantaged women-owned",
    "VSA": "Veteran-owned", "ISBEE": "Indian small business economic enterprise",
}


def set_aside_name(code, text):
    if code in SET_ASIDES:
        return SET_ASIDES[code]
    return (text or "Not stated").capitalize().rstrip(".")


def sector(naics_code):
    return SECTORS.get((naics_code or "")[:2], "Other industries")


def branch_label(subagency):
    """Same rule as the database's branch_label()."""
    s = (subagency or "").lower()
    if not s:
        return "Other DoD"
    for needle, label in (("navy", "Navy"), ("army", "Army"), ("air force", "Air Force"),
                          ("logistics agency", "DLA"), ("information systems agency", "DISA")):
        if needle in s:
            return label
    return "Other DoD"


_SUFFIX = re.compile(r"\b(INC|INCORPORATED|LLC|L L C|CORP|CORPORATION|CO|COMPANY|LTD|LP|THE)\b|\s+")


def company_key(name):
    """Same rule as the database's company_key()."""
    return _SUFFIX.sub("", re.sub(r"[^A-Z0-9 ]", " ", (name or "?").upper()))


# ------------------------------------------------------------------ small cache
# The data changes once a day, and some nationwide answers take a second or two to add up.
_CACHE = {}
TTL = 300


def cached(fn):
    def wrapper(*args):
        key = (fn.__name__, args)
        hit = _CACHE.get(key)
        if hit and time.time() - hit[0] < TTL:
            return hit[1]
        value = fn(*args)
        _CACHE[key] = (time.time(), value)
        return value
    wrapper.__name__ = fn.__name__
    return wrapper


# ------------------------------------------------------------------ place filter
def place_sql(place):
    """(sql, params) to AND onto a query over mv_scope / v_runway."""
    if not place:
        return "", []
    if place == "hr":
        return (" AND pop_state = 'VA' AND county_code IN (SELECT county_code FROM localities WHERE active)", [])
    if place == "abroad":
        return " AND pop_country IS NOT NULL AND pop_country <> 'USA'", []
    if place in STATES:
        return " AND pop_state = %s AND coalesce(pop_country, 'USA') = 'USA'", [place]
    raise ValueError("unknown place")


def place_name(place):
    if not place:
        return "the US and abroad"
    if place == "hr":
        return "Hampton Roads, Virginia"
    if place == "abroad":
        return "outside the US"
    return STATES.get(place, place)


def runway_months():
    return int(db.one("SELECT setting('runway_months') AS v")["v"])


# ------------------------------------------------------------------ overview
@cached
def overview(place):
    psql, pp = place_sql(place)
    head = db.one("SELECT details_pending, scope_awards, last_fy, last_fy_amount, small_fy_amount FROM headline()") or {}
    head.update(db.one(f"""
        SELECT coalesce(sum(amount), 0) AS runway_amount, count(*) AS runway_count,
               coalesce(sum(amount) FILTER (WHERE days_left < 183), 0) AS next6_amount,
               count(*) FILTER (WHERE days_left < 183) AS next6_count,
               count(*) FILTER (WHERE has_detail) AS detailed,
               count(*) FILTER (WHERE has_detail AND sole_source) AS sole_source,
               count(*) FILTER (WHERE has_detail AND set_aside_used) AS set_aside
        FROM v_runway WHERE true {psql}""", pp))
    states = db.query("""SELECT pop_state AS code, count(*) AS n, sum(amount) AS amount FROM v_runway
                         WHERE pop_state IS NOT NULL AND coalesce(pop_country, 'USA') = 'USA'
                         GROUP BY 1 ORDER BY 1""")
    return {
        "headline": head,
        "place": place, "place_name": place_name(place),
        "places": [dict(s, name=STATES[s["code"]]) for s in states if s["code"] in STATES],
        "runway_months": runway_months(),
        "events": db.query("""SELECT e.kind, e.generated_id, e.title, e.detail, e.amount, e.created_at,
                                     coalesce(a.parent_name, a.recipient_name) AS who
                              FROM events e LEFT JOIN awards a USING (generated_id)
                              ORDER BY e.created_at DESC, e.id DESC LIMIT 14"""),
        "last_run": db.one("""SELECT id, mode, started_at, finished_at, status, rows_written, message
                              FROM fetch_runs WHERE status IN ('ok', 'partial') ORDER BY id DESC LIMIT 1"""),
        "running": db.one("""SELECT mode, started_at FROM fetch_runs WHERE status = 'running'
                             AND started_at > now() - interval '12 hours' ORDER BY id DESC LIMIT 1"""),
        "nationwide_ready": (db.one("SELECT setting('data_scope') AS v")["v"] or "") == "nationwide",
        "lag_days": int(db.one("SELECT setting('reporting_lag_days') AS v")["v"]),
        "floor": float(db.one("SELECT setting('award_floor') AS v")["v"]),
        "branches": BRANCHES,
    }


# ------------------------------------------------------------------ the runway
RUNWAY_COLS = """generated_id AS id, award_id, company, recipient_name, branch, amount, base_and_all_options AS ceiling,
                 final_end, end_date, potential_end_date, days_left, has_detail, sole_source, set_aside_used,
                 offers, small_business, options_left, left(description, 90) AS description, city, pop_state"""
SWARM_COLS = """generated_id AS id, award_id, company, recipient_name, branch, amount, final_end, days_left,
                has_detail, sole_source, set_aside_used, left(description, 60) AS description, city, pop_state"""


def _like(q):
    return "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


def runway_filters(f, with_extra=True):
    """f: dict of place, window (months), size, comp, q, branches. Returns (sql, params)."""
    sql, params = place_sql(f.get("place", ""))
    sql += " AND days_left <= %s"
    params.append(int(round(int(f.get("window") or 24) * 30.44)))
    if f.get("size"):
        sql += " AND amount >= %s"
        params.append(float(f["size"]))
    if not with_extra:
        return sql, params
    comp = f.get("comp")
    if comp == "sole":
        sql += " AND has_detail AND sole_source"
    elif comp == "competed":
        sql += " AND has_detail AND NOT coalesce(sole_source, false)"
    elif comp == "setaside":
        sql += " AND set_aside_used"
    if f.get("q"):
        sql += """ AND (company ILIKE %s OR recipient_name ILIKE %s OR description ILIKE %s
                        OR award_id ILIKE %s OR city ILIKE %s)"""
        params += [_like(f["q"])] * 5
    if f.get("branches"):
        sql += " AND branch = ANY(%s)"
        params.append(list(f["branches"]))
    return sql, params


def runway(f, offset=0, limit=25, sort="final_end", swarm=False, swarm_max=1500):
    where, params = runway_filters(f)
    order = "amount DESC NULLS LAST" if sort == "amount" else "final_end, amount DESC NULLS LAST"
    out = {
        "rows": db.query(f"SELECT {RUNWAY_COLS} FROM v_runway WHERE true {where} ORDER BY {order} OFFSET %s LIMIT %s",
                         params + [int(offset), int(limit)]),
        "summary": db.one(f"SELECT count(*) AS n, coalesce(sum(amount), 0) AS amount FROM v_runway WHERE true {where}",
                          params),
    }
    if swarm:
        base, bp = runway_filters(f, with_extra=False)
        out["swarm"] = db.query(f"SELECT {SWARM_COLS} FROM v_runway WHERE true {base} "
                                "ORDER BY amount DESC NULLS LAST LIMIT %s", bp + [swarm_max])
        out["swarm_total"] = db.one(f"SELECT count(*) AS n FROM v_runway WHERE true {base}", bp)["n"]
        out["branch_counts"] = db.query(f"SELECT branch, count(*) AS n FROM v_runway WHERE true {base} GROUP BY 1", bp)
    return out


# ------------------------------------------------------------------ contracts and companies
def award(gid):
    a = db.one("""SELECT *, (SELECT name FROM localities l WHERE l.county_code = v.county_code
                             AND v.pop_state = 'VA') AS locality
                  FROM v_company_awards v WHERE generated_id = %s""", (gid,))
    if not a:
        return None
    a["sector"] = sector(a.get("naics_code"))
    a["state_name"] = STATES.get(a.get("pop_state") or "")
    a["company_others"] = db.query(f"""
        SELECT {RUNWAY_COLS} FROM v_runway WHERE company_key = %s AND generated_id <> %s
        ORDER BY final_end LIMIT 8""", (a["company_key"], gid))
    return a


@cached
def companies(place):
    psql, pp = place_sql(place)
    months = runway_months()
    return db.query(f"""
        WITH top AS (SELECT company_key FROM mv_scope WHERE true {psql}
                     GROUP BY 1 ORDER BY sum(amount) DESC NULLS LAST LIMIT 60)
        SELECT company_key AS key, max(company) AS company, count(*) AS awards, sum(amount) AS amount,
               count(*) FILTER (WHERE final_end >= current_date
                                AND final_end < current_date + make_interval(months => %s)) AS ending,
               coalesce(sum(amount) FILTER (WHERE final_end >= current_date
                                AND final_end < current_date + make_interval(months => %s)), 0) AS ending_amount,
               bool_and(small_business) AS small_business,
               array_agg(DISTINCT branch) AS branches,
               (array_agg(naics_desc ORDER BY amount DESC NULLS LAST))[1] AS main_industry,
               (array_agg(city ORDER BY amount DESC NULLS LAST))[1] AS main_city,
               (array_agg(pop_state ORDER BY amount DESC NULLS LAST))[1] AS main_state
        FROM mv_scope WHERE company_key IN (SELECT company_key FROM top) {psql}
        GROUP BY company_key ORDER BY amount DESC NULLS LAST""", pp + [months, months] + pp)


def company(key):
    months = runway_months()
    c = db.one("""
        SELECT company_key, max(company) AS company, count(*) AS awards, sum(amount) AS amount,
               count(*) FILTER (WHERE final_end >= current_date
                                AND final_end < current_date + make_interval(months => %s)) AS ending,
               coalesce(sum(amount) FILTER (WHERE final_end >= current_date
                                AND final_end < current_date + make_interval(months => %s)), 0) AS ending_amount,
               bool_and(small_business) AS small_business,
               (array_agg(naics_desc ORDER BY amount DESC NULLS LAST))[1] AS main_industry,
               (array_agg(recipient_name ORDER BY amount DESC NULLS LAST))[1] AS main_name
        FROM mv_scope WHERE company_key = %s GROUP BY company_key""", (months, months, key))
    if not c:
        return None
    c["by_branch"] = db.query("""SELECT branch, count(*) AS awards, sum(amount) AS amount FROM mv_scope
                                 WHERE company_key = %s GROUP BY branch ORDER BY 3 DESC""", (key,))
    c["by_state"] = db.query("""SELECT coalesce(pop_state, 'abroad') AS code, count(*) AS awards, sum(amount) AS amount
                                FROM mv_scope WHERE company_key = %s GROUP BY 1 ORDER BY 3 DESC LIMIT 8""", (key,))
    for r in c["by_state"]:
        r["name"] = STATES.get(r["code"], "Outside the US" if r["code"] == "abroad" else r["code"])
    c["subsidiaries"] = db.query("""SELECT recipient_name AS name, count(*) AS awards, sum(amount) AS amount
                                    FROM mv_scope WHERE company_key = %s
                                    GROUP BY recipient_name ORDER BY 3 DESC LIMIT 8""", (key,))
    c["ending_list"] = db.query(f"SELECT {RUNWAY_COLS} FROM v_runway WHERE company_key = %s "
                                "ORDER BY final_end LIMIT 40", (key,))
    c["largest"] = db.query("""SELECT generated_id AS id, award_id, branch, amount, start_date, final_end,
                                      left(description, 90) AS description
                               FROM mv_scope WHERE company_key = %s
                               ORDER BY amount DESC NULLS LAST LIMIT 10""", (key,))
    c["new_by_year"] = db.query("""SELECT fiscal_year(start_date) AS fy, count(*) AS awards, sum(amount) AS amount
                                   FROM mv_scope WHERE company_key = %s AND start_date >= current_date - interval '6 years'
                                   GROUP BY 1 ORDER BY 1""", (key,))
    return c


def search(q):
    """Companies with tracked contracts whose name contains q."""
    like = _like(q)
    return db.query("""SELECT company_key AS key, max(company) AS company, count(*) AS awards, sum(amount) AS amount
                       FROM mv_scope WHERE company ILIKE %s OR recipient_name ILIKE %s
                       GROUP BY 1 ORDER BY 4 DESC NULLS LAST LIMIT 8""", (like, like))


# ------------------------------------------------------------------ follow the money (Sankey)
@cached
def flow(place, top_companies=10, top_sectors=7):
    """Branch -> industry -> company, for contracts still running."""
    psql, pp = place_sql(place)
    rows = db.query(f"""SELECT branch, naics_code, company_key, max(company) AS company, sum(amount) AS amount
                        FROM mv_scope
                        WHERE final_end >= current_date AND amount > 0 {psql}
                        GROUP BY 1, 2, 3""", pp)
    by_company, names = defaultdict(float), {}
    for r in rows:
        by_company[r["company_key"]] += float(r["amount"])
        names[r["company_key"]] = r["company"]
    top = set(sorted(by_company, key=by_company.get, reverse=True)[:top_companies])
    by_sector = defaultdict(float)
    for r in rows:
        by_sector[sector(r["naics_code"])] += float(r["amount"])
    keep = set(sorted(by_sector, key=by_sector.get, reverse=True)[:top_sectors])
    links = defaultdict(float)
    for r in rows:
        sec = sector(r["naics_code"])
        sec = sec if sec in keep else "Other industries"
        co = names[r["company_key"]] if r["company_key"] in top else "All other companies"
        links[("b:" + r["branch"], "s:" + sec)] += float(r["amount"])
        links[("s:" + sec, "c:" + co)] += float(r["amount"])
    return {"links": [{"source": s, "target": t, "value": v} for (s, t), v in links.items()],
            "total": sum(by_company.values()), "companies": len(by_company), "place_name": place_name(place)}


# ------------------------------------------------------------------ money, trends, places
def last_full_fy():
    return db.one("SELECT last_full_fy() AS y")["y"]


@cached
def money(place):
    fy = last_full_fy()
    cats = {}
    for cat in ("branch", "naics", "state", "recipient", "sb_recipient", "psc"):
        cats[cat] = db.query("""SELECT code, name, amount,
                                   (SELECT amount FROM category_totals p WHERE p.category = c.category
                                    AND p.fiscal_year = c.fiscal_year - 1 AND p.name = c.name) AS prev
                                FROM category_totals c WHERE category = %s AND fiscal_year = %s
                                ORDER BY amount DESC""", (cat, fy))
    psql, pp = place_sql(place)
    return {
        "fiscal_year": fy,
        "fy_totals": db.query("""SELECT r.fiscal_year, r.amount AS total, s.amount AS small_business
                                 FROM fy_totals r LEFT JOIN fy_totals s
                                   ON s.series = 'small_business' AND s.fiscal_year = r.fiscal_year
                                 WHERE r.series = 'dod' AND r.amount > 0 ORDER BY 1"""),
        "monthly": db.query("SELECT month, fiscal_year, amount, complete FROM v_monthly WHERE amount > 0 ORDER BY month"),
        "categories": cats,
        "set_asides": [dict(r, name=set_aside_name(r["code"], r["name"])) for r in db.query(
            f"""SELECT set_aside_code AS code, max(set_aside) AS name, count(*) AS awards, sum(amount) AS amount
               FROM v_runway WHERE has_detail {psql} GROUP BY 1 ORDER BY 3 DESC""", pp)],
        "competition": db.query(f"""SELECT CASE WHEN sole_source THEN 'Not competed'
                                               WHEN competed IS NULL THEN 'Not stated' ELSE 'Competed' END AS name,
                                          count(*) AS awards, sum(amount) AS amount
                                   FROM v_runway WHERE has_detail {psql} GROUP BY 1 ORDER BY 2 DESC""", pp),
        "place_name": place_name(place),
    }


@cached
def trends():
    """Five years of every DoD contract dollar: by branch, the largest companies' ranks,
    the kinds of work that grew or shrank, and each state."""
    full = last_full_fy()
    rows = db.query("SELECT category, fiscal_year, code, name, amount FROM category_totals ORDER BY fiscal_year")
    # a new fiscal year has no published contracts for its first two or three months (the 90-day lag)
    spent = defaultdict(float)
    for r in rows:
        spent[r["fiscal_year"]] += float(r["amount"] or 0)
    rows = [r for r in rows if spent[r["fiscal_year"]] > 0]
    fys = sorted({r["fiscal_year"] for r in rows})
    by = defaultdict(list)
    for r in rows:
        by[r["category"]].append(r)

    branch = defaultdict(lambda: defaultdict(float))
    for r in by["branch"]:
        branch[branch_label(r["name"])][r["fiscal_year"]] += float(r["amount"])
    branches = [{"branch": b, "values": [branch[b].get(fy, 0) for fy in fys]} for b in BRANCHES if b in branch]

    # companies: registrations of one company add up, ranked within each year
    co = defaultdict(lambda: defaultdict(float))
    names = {}
    for r in by["recipient"]:
        k = company_key(r["name"])
        co[k][r["fiscal_year"]] += float(r["amount"])
        names.setdefault(k, r["name"])
    ranks = {}
    for fy in fys:
        order = sorted((k for k in co if co[k].get(fy)), key=lambda k: -co[k][fy])
        for i, k in enumerate(order):
            ranks[(k, fy)] = i + 1
    ref = full if full in fys else (fys[-1] if fys else None)
    leaders = sorted((k for k in co if co[k].get(ref)), key=lambda k: -co[k][ref])[:10] if ref else []
    companies = [{"key": k, "name": names[k], "values": [co[k].get(fy, 0) for fy in fys],
                  "ranks": [ranks.get((k, fy)) for fy in fys]} for k in leaders]

    # kinds of work (6-digit industries) that grew or shrank between the last two complete years
    grew = []
    if full in fys and full - 1 in fys:
        cur = {r["code"]: r for r in by["naics"] if r["fiscal_year"] == full}
        prev = {r["code"]: r for r in by["naics"] if r["fiscal_year"] == full - 1}
        for code in cur.keys() & prev.keys():
            grew.append({"code": code, "name": cur[code]["name"], "now": float(cur[code]["amount"]),
                         "before": float(prev[code]["amount"]),
                         "change": float(cur[code]["amount"]) - float(prev[code]["amount"])})
        grew.sort(key=lambda r: r["change"])
        grew = grew[:8] + [r for r in grew[-8:] if r not in grew[:8]]

    states = defaultdict(lambda: [0.0] * len(fys))
    for r in by["state"]:
        code = r["code"] or ""
        if code in STATES:
            states[code][fys.index(r["fiscal_year"])] = float(r["amount"])
    return {
        "fys": fys, "last_full_fy": full,
        "branches": branches,
        "companies": companies,
        "industries": grew,
        "states": [{"code": c, "name": STATES[c], "values": v} for c, v in states.items()],
        "monthly": db.query("SELECT month, fiscal_year, amount, complete FROM v_monthly WHERE amount > 0 ORDER BY month"),
    }


@cached
def wave(place):
    """Dollars reaching their final end date in each fiscal quarter, by branch."""
    psql, pp = place_sql(place)
    return db.query(f"""SELECT fiscal_year(final_end) AS fy, fiscal_quarter(final_end) AS q, branch,
                               count(*) AS n, sum(amount) AS amount
                        FROM v_runway WHERE true {psql} GROUP BY 1, 2, 3 ORDER BY 1, 2""", pp)


@cached
def new_awards(place):
    """New contracts of the size floor and up, by the month they started, and branch."""
    psql, pp = place_sql(place)
    return db.query(f"""SELECT date_trunc('month', start_date)::date AS month, month_is_complete(
                                   date_trunc('month', start_date)::date) AS complete,
                               branch, count(*) AS n, sum(amount) AS amount
                        FROM mv_scope
                        WHERE start_date >= date_trunc('month', current_date) - interval '24 months'
                          AND start_date <= current_date {psql}
                        GROUP BY 1, 2, 3 ORDER BY 1""", pp)


def state(code):
    if code not in STATES:
        return None
    psql, pp = place_sql(code)
    months = runway_months()
    rank = db.query("""SELECT code, fiscal_year, amount,
                              rank() OVER (PARTITION BY fiscal_year ORDER BY amount DESC) AS rank
                       FROM category_totals WHERE category = 'state' ORDER BY fiscal_year""")
    return {
        "code": code, "name": STATES[code],
        "years": [r for r in rank if r["code"] == code],
        "runway": db.one(f"SELECT count(*) AS n, coalesce(sum(amount), 0) AS amount FROM v_runway WHERE true {psql}", pp),
        "by_branch": db.query(f"""SELECT branch, count(*) AS awards, sum(amount) AS amount FROM mv_scope
                                  WHERE final_end >= current_date {psql} GROUP BY 1 ORDER BY 3 DESC""", pp),
        "companies": db.query(f"""SELECT company_key AS key, max(company) AS company, count(*) AS awards,
                                         sum(amount) AS amount FROM mv_scope
                                  WHERE final_end >= current_date {psql} GROUP BY 1 ORDER BY 4 DESC NULLS LAST LIMIT 8""",
                              pp),
        "ending": db.query(f"""SELECT {RUNWAY_COLS} FROM v_runway WHERE true {psql}
                               ORDER BY amount DESC NULLS LAST LIMIT 6""", pp),
        "cities": db.query(f"""SELECT city AS name, count(*) AS awards, sum(amount) AS amount FROM mv_scope
                               WHERE final_end >= current_date AND city IS NOT NULL {psql}
                               GROUP BY 1 ORDER BY 3 DESC LIMIT 6""", pp),
        "months": months,
    }


# ------------------------------------------------------------------ kits and watchlist
def kits():
    return {
        "summary": db.one("""SELECT count(*) AS contracts, count(DISTINCT holder) AS holders, sum(orders) AS orders,
                                    sum(obligated) AS obligated, max(order_end) AS order_end, max(checked_at) AS checked_at
                             FROM kit_idvs"""),
        "holders": db.query("""SELECT holder, count(*) AS contracts, sum(orders) AS orders, sum(obligated) AS obligated
                               FROM kit_idvs GROUP BY holder ORDER BY 4 DESC NULLS LAST"""),
        "orders": db.query("""SELECT piid, holder, description, amount, start_date, end_date
                              FROM kit_orders ORDER BY amount DESC NULLS LAST LIMIT 10"""),
        "suppliers": db.query("""SELECT sub_name, prime_recipient, sum(amount) AS amount, count(*) AS subawards,
                                        max(sub_date) AS latest
                                 FROM subawards GROUP BY 1, 2 ORDER BY 3 DESC NULLS LAST LIMIT 15"""),
    }


def watchlist():
    cos = db.query("SELECT * FROM companies ORDER BY total_amount DESC NULLS LAST, display_name")
    for c in cos:
        c["awards"] = db.query("""SELECT v.generated_id AS id, v.award_id, v.branch, v.amount, v.final_end,
                                         v.city, left(v.description, 80) AS description
                                  FROM company_awards ca JOIN v_company_awards v USING (generated_id)
                                  WHERE ca.company_id = %s ORDER BY v.amount DESC NULLS LAST LIMIT 5""", (c["id"],))
    return cos


def history_start(today=None):
    """October 1 of the first fiscal year loaded."""
    today = today or date.today()
    years = int(db.one("SELECT setting('history_years') AS v")["v"])
    fy = today.year + (1 if today.month >= 10 else 0)
    return date(fy - years, 10, 1)


def lookup_cached(name, max_age_hours=24):
    row = db.one("""SELECT payload FROM live_lookups
                    WHERE name = %s AND fetched_at > now() - make_interval(hours => %s)""", (name, max_age_hours))
    return row["payload"] if row else None


def lookup_save(name, payload):
    import json
    db.execute("""INSERT INTO live_lookups (name, payload) VALUES (%s, %s::jsonb)
                  ON CONFLICT (name) DO UPDATE SET payload = EXCLUDED.payload, fetched_at = now()""",
               (name, json.dumps(payload, default=str)))

