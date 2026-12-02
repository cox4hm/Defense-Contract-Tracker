"""Flask web app: dashboard, JSON API and a small admin page."""
import csv
import hmac
import io
import json
import logging
from datetime import date, datetime
from decimal import Decimal

from flask import Flask, Response, abort, jsonify, redirect, render_template, request, session, url_for
from werkzeug.middleware.proxy_fix import ProxyFix
from flask.json.provider import DefaultJSONProvider

from . import config, db, prospects as P, queries as Q
from . import usaspending as api

log = logging.getLogger("web")

# Someone is waiting on the page: short pauses and few retries for the live company lookup
api.PAUSE = 0
api.BACKOFF = [3]
api.TIMEOUT = 25


class JSONProvider(DefaultJSONProvider):
    def default(self, o):
        if isinstance(o, Decimal):
            return float(o)
        if isinstance(o, (date, datetime)):
            return o.isoformat()
        return super().default(o)


def arg_place():
    place = request.args.get("place", "").strip()
    if place and place not in ("hr", "abroad") and place not in Q.STATES:
        abort(400, "unknown place")
    return place


def runway_args():
    branches = [b for b in request.args.get("branches", "").split(",") if b in Q.BRANCHES]
    window = request.args.get("window", "24")
    return {
        "place": arg_place(),
        "window": int(window) if window in ("6", "12", "24") else 24,
        "size": float(request.args.get("size") or 0),
        "comp": request.args.get("comp", "") if request.args.get("comp") in ("sole", "competed", "setaside") else "",
        "q": request.args.get("q", "").strip()[:80],
        "branches": branches if 0 < len(branches) < len(Q.BRANCHES) else [],
    }


def live_lookup(name):
    """Every DoD contract to a company (any size, last five years), straight from USAspending."""
    cached = Q.lookup_cached(name)
    if cached:
        return cached
    start = Q.history_start()
    f = api.contract_filters(start, date.today(), recipient=name)
    count = api.award_count(f)
    by_fy = api.spending_over_time(f, "fiscal_year") if count else []
    by_branch = api.spending_by_category("awarding_subagency", f, 12) if count else []
    rows = api.awards(f, max_rows=60) if count else []
    if rows:
        from . import loader            # keep them so each one opens in the contract drawer
        loader.save_awards(rows)
    payload = {
        "name": name, "count": count, "since": start.isoformat(),
        "by_fy": [{"fy": fy, "amount": amt} for fy, amt in by_fy],
        "by_branch": [{"name": r["name"], "branch": Q.branch_label(r["name"]), "amount": r["amount"]} for r in by_branch],
        "awards": [{"id": r["generated_id"], "award_id": r["award_id"], "recipient": r["recipient_name"],
                    "description": (r["description"] or "")[:90], "amount": r["amount"],
                    "start_date": r["start_date"], "end_date": r["end_date"],
                    "branch": Q.branch_label(r["awarding_subagency"]), "state": r["pop_state"]} for r in rows],
    }
    payload = json.loads(json.dumps(payload, default=str))
    Q.lookup_save(name, payload)
    return payload


def create_app():
    app = Flask(__name__)
    app.wsgi_app = ProxyFix(app.wsgi_app, x_proto=1, x_host=1)   # behind Caddy: keep https in links
    app.json = JSONProvider(app)
    app.secret_key = (config.ADMIN_TOKEN or "dev-only-not-secret") + "-session"

    def _admin_ok():
        return bool(config.ADMIN_TOKEN) and session.get("admin") is True

    @app.get("/")
    def index():
        return render_template("index.html", portfolio_url=config.PORTFOLIO_URL, source_url=config.SOURCE_URL)

    @app.get("/api/overview")
    def api_overview():
        return jsonify(Q.overview(arg_place()))

    @app.get("/api/runway")
    def api_runway():
        f = runway_args()
        sort = "amount" if request.args.get("sort") == "amount" else "final_end"
        offset = max(0, int(request.args.get("offset", 0)))
        limit = min(100, max(1, int(request.args.get("limit", 25))))
        return jsonify(Q.runway(f, offset, limit, sort, swarm=request.args.get("swarm") == "1"))

    @app.get("/api/award/<path:gid>")
    def api_award(gid):
        a = Q.award(gid)
        return jsonify(a) if a else abort(404)

    @app.get("/api/companies")
    def api_companies():
        return jsonify(Q.companies(arg_place()))

    @app.get("/api/company/<path:key>")
    def api_company(key):
        c = Q.company(key)
        return jsonify(c) if c else abort(404)

    @app.get("/api/search")
    def api_search():
        q = request.args.get("q", "").strip()[:60]
        if len(q) < 2:
            return jsonify({"local": [], "remote": []})
        local = Q.search(q)
        remote = []
        try:
            known = {Q.company_key(r["company"]) for r in local}
            remote = [n for n in api.recipient_names(q, 10) if Q.company_key(n) not in known][:6]
        except api.ApiError as exc:
            log.warning("company search: USAspending didn't answer (%s)", exc)
        return jsonify({"local": local, "remote": remote})

    @app.get("/api/lookup")
    def api_lookup():
        name = request.args.get("name", "").strip()[:120]
        if len(name) < 2:
            abort(400, "name required")
        try:
            return jsonify(live_lookup(name))
        except api.ApiError as exc:
            log.warning("lookup %s: %s", name, exc)
            return jsonify({"error": "USAspending.gov didn't answer. Try again in a minute."}), 503

    @app.get("/api/flow")
    def api_flow():
        return jsonify(Q.flow(arg_place()))

    @app.get("/api/money")
    def api_money():
        return jsonify(Q.money(arg_place()))

    @app.get("/api/trends")
    def api_trends():
        return jsonify(Q.trends())

    @app.get("/api/wave")
    def api_wave():
        return jsonify(Q.wave(arg_place()))

    @app.get("/api/new-awards")
    def api_new_awards():
        return jsonify(Q.new_awards(arg_place()))

    @app.get("/api/state/<code>")
    def api_state(code):
        s = Q.state(code.upper())
        return jsonify(s) if s else abort(404)

    @app.get("/api/kits")
    def api_kits():
        return jsonify(Q.kits())

    def prospect_args():
        family = request.args.get("family", "")
        codes = None
        if family not in P.FAMILIES:
            family = ""
            codes = P.parse_codes(request.args.get("codes", ""))
            if not codes:
                abort(400, "Choose a product group, or enter up to 8 four-digit product codes such as 5180.")
        st = request.args.get("state", "").upper()
        if st and st not in Q.STATES:
            abort(400, "unknown state")
        months = int(request.args.get("months", 12)) if request.args.get("months") in ("12", "36") else 12
        return {"family": family, "codes": codes, "state": st, "months": months}

    @app.get("/api/prospect-families")
    def api_prospect_families():
        return jsonify({"families": [{"key": k, "label": v[0], "codes": v[1], "blurb": v[2]} for k, v in P.FAMILIES.items()],
                        "states": sorted(Q.STATES.items(), key=lambda kv: kv[1])})

    @app.get("/api/prospects")
    def api_prospects():
        try:
            return jsonify(P.search(**prospect_args()))
        except api.ApiError as exc:
            log.warning("prospects: %s", exc)
            return jsonify({"error": "USAspending didn't answer in time. Try again in a minute."}), 503

    @app.get("/api/prospects.csv")
    def api_prospects_csv():
        kind = "offices" if request.args.get("kind") == "offices" else "contracts"
        a = prospect_args()
        try:
            payload = P.search(**a)
        except api.ApiError:
            abort(503, "USAspending didn't answer in time. Try again in a minute.")
        header, rows = P.csv_rows(payload, kind)
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(header)
        for r in rows:
            # a cell starting with = + - @ would run as a formula in Excel
            w.writerow(["'" + v if isinstance(v, str) and v[:1] in "=+-@" else v for v in r])
        name = f"buyers-{a['family'] or '-'.join(a['codes'])}{'-' + a['state'] if a['state'] else ''}-{kind}.csv"
        return Response(buf.getvalue(), mimetype="text/csv",
                        headers={"Content-Disposition": f'attachment; filename="{name}"'})

    @app.get("/api/watchlist")
    def api_watchlist():
        return jsonify(Q.watchlist())

    @app.get("/health")
    def health():
        return jsonify({"ok": True, "last_run": db.one(
            "SELECT status, mode, finished_at FROM fetch_runs ORDER BY id DESC LIMIT 1")})

    @app.errorhandler(400)
    def bad_request(e):
        return jsonify({"error": str(e.description)}), 400

    # ------------------------------------------------------------------ admin
    @app.route("/admin", methods=["GET", "POST"])
    def admin():
        if request.method == "POST" and "token" in request.form:
            if config.ADMIN_TOKEN and hmac.compare_digest(request.form["token"], config.ADMIN_TOKEN):
                session["admin"] = True
            return redirect(url_for("admin"))
        if not _admin_ok():
            return render_template("admin_login.html", configured=bool(config.ADMIN_TOKEN))
        return render_template(
            "admin.html",
            companies=db.query("SELECT * FROM companies ORDER BY display_name"),
            settings=db.query("SELECT * FROM settings ORDER BY key"),
            localities=db.query("SELECT * FROM localities ORDER BY name"),
            runs=db.query("SELECT * FROM fetch_runs ORDER BY id DESC LIMIT 15"),
            pending=db.one("SELECT details_pending FROM headline()")["details_pending"],
        )

    def _require_admin():
        if not _admin_ok():
            abort(403)

    @app.post("/admin/company")
    def admin_add_company():
        _require_admin()
        name = request.form.get("display_name", "").strip()
        text = request.form.get("search_text", "").strip()
        if name and text:
            db.execute("""INSERT INTO companies (display_name, search_text, note) VALUES (%s, %s, %s)
                          ON CONFLICT (search_text) DO UPDATE SET display_name = EXCLUDED.display_name""",
                       (name, text, request.form.get("note", "").strip() or None))
        return redirect(url_for("admin"))

    @app.post("/admin/company/<int:company_id>/delete")
    def admin_delete_company(company_id):
        _require_admin()
        db.execute("DELETE FROM companies WHERE id = %s", (company_id,))
        return redirect(url_for("admin"))

    @app.post("/admin/locality/<fips5>/toggle")
    def admin_toggle_locality(fips5):
        _require_admin()
        db.execute("UPDATE localities SET active = NOT active WHERE fips5 = %s", (fips5,))
        return redirect(url_for("admin"))

    @app.post("/admin/settings")
    def admin_settings():
        _require_admin()
        for key, value in request.form.items():
            if not key.startswith("setting:"):
                continue
            key, value = key[len("setting:"):], value.strip()
            if key == "kits_keywords":
                try:
                    parsed = json.loads(value)
                    assert isinstance(parsed, list) and all(isinstance(x, str) for x in parsed)
                except Exception:
                    abort(400, "kits_keywords must be a JSON list of strings")
            db.execute("UPDATE settings SET value = %s WHERE key = %s", (value, key))
        return redirect(url_for("admin"))

    @app.post("/admin/logout")
    def admin_logout():
        session.clear()
        return redirect(url_for("index"))

    return app

