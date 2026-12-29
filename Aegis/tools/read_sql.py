"""Compile a deliberately small SQL language. Never render free-form model SQL."""
import os
import re
import socket
from urllib.parse import parse_qs, urlparse

import psycopg
import sqlglot
from sqlglot import exp as e

SCHEMA = {
    "trades": "symbol side quantity price realized_pnl created_at",
    "positions": "symbol remaining_quantity entry_price status updated_at",
    "orders": "symbol side quantity price order_type updated_at",
    "wallet_transactions": "transaction_type reference_type amount balance_after created_at",
    "wallet_accounts": "available_balance",
}
LIMIT = 50
OPS = {e.Add: "+", e.Sub: "-", e.Mul: "*", e.Div: "/", e.And: "AND", e.Or: "OR",
       e.EQ: "=", e.NEQ: "<>", e.GT: ">", e.GTE: ">=", e.LT: "<", e.LTE: "<="}
FUNCS = {e.Sum: "SUM", e.Avg: "AVG", e.Min: "MIN", e.Max: "MAX", e.Count: "COUNT",
         e.Abs: "ABS"}


def require(condition):
    if not condition:
        raise ValueError("Unsupported analytics SQL")


def only(node, *keys):
    require(all(k in keys or v is None or v is False or v == [] for k, v in node.args.items()))


def name(node):
    require(type(node) is e.Identifier and re.fullmatch("[a-zA-Z_][a-zA-Z_0-9]{0,47}", node.name))
    return node.name.lower()


def compile_query(source):
    require(0 < len(source) <= 1800)
    statements = sqlglot.parse(source, read="postgres")
    require(len(statements) == 1 and type(statements[0]) is e.Select)
    q = statements[0]
    require(sum(1 for _ in q.walk()) <= 160 and 1 <= len(q.expressions) <= 12)
    only(q, "expressions", "from", "where", "group", "having", "order", "limit", "distinct")
    require(q.args.get("from"))
    table = q.args["from"].this
    require(type(table) is e.Table)
    only(table, "this")
    view = name(table.this)
    require(view in SCHEMA)
    columns = SCHEMA[view].split()
    params = []
    aliases = set()

    def expression(node, ordering=False):
        kind = type(node)
        if kind is e.Column:
            only(node, "this")
            col = name(node.this)
            require(col in columns or (ordering and col in aliases))
            return '"' + col + '"'
        if kind is e.Literal:
            value = node.this
            require(len(value) <= 128)
            if not node.is_string:
                require(re.fullmatch(r"[0-9]{1,16}(\.[0-9]{1,8})?", value))
                from decimal import Decimal
                value = Decimal(value) if "." in value else int(value)
            params.append(value)
            return "%s"
        if kind in OPS:
            only(node, "this", "expression", "typed")
            return f"({expression(node.this)} {OPS[kind]} {expression(node.expression)})"
        if kind in FUNCS:
            only(node, "this", "big_int")
            if kind is e.Count and type(node.this) is e.Star:
                only(node.this)
                return "COUNT(*)"
            return f"{FUNCS[kind]}({expression(node.this)})"
        if kind is e.Paren:
            return expression(node.this)
        if kind is e.CurrentDate:
            only(node)
            return "CURRENT_DATE"
        if kind is e.TimestampTrunc:
            only(node, "unit", "this")
            unit = node.args["unit"].name.lower()
            require(unit in ("day", "week", "month", "quarter", "year"))
            return f"date_trunc('{unit}', {expression(node.this)})"
        raise ValueError("Unsupported expression")

    fields = []
    for item in q.expressions:
        if type(item) is e.Alias:
            alias = name(item.args["alias"])
            require(alias not in aliases)
            aliases.add(alias)
            fields.append(expression(item.this) + ' AS "' + alias + '"')
        else:
            fields.append(expression(item))
    distinct = q.args.get("distinct")
    if distinct:
        only(distinct)
    sql = "SELECT " + ("DISTINCT " if distinct else "") + ", ".join(fields) + " FROM analytics." + view
    for key in ("where", "group", "having", "order"):
        clause = q.args.get(key)
        if not clause:
            continue
        if key == "group":
            only(clause, "expressions")
            sql += " GROUP BY " + ", ".join(map(expression, clause.expressions))
        elif key == "order":
            only(clause, "expressions")
            parts = []
            for term in clause.expressions:
                only(term, "this", "desc", "nulls_first")
                parts.append(expression(term.this, True) + (" DESC" if term.args.get("desc") else " ASC")
                             + (" NULLS FIRST" if term.args.get("nulls_first") else " NULLS LAST"))
            sql += " ORDER BY " + ", ".join(parts)
        else:
            sql += " " + key.upper() + " " + expression(clause.this)
    limit = LIMIT
    if q.args.get("limit"):
        only(q.args["limit"], "expression")
        count = q.args["limit"].expression
        require(type(count) is e.Literal and count.is_int and int(count.this) > 0)
        limit = min(limit, int(count.this))
    return sql + " LIMIT %s", [*params, limit]


def execute(uid, compiled):
    require(isinstance(uid, str) and 0 < len(uid) <= 128)
    dsn = os.environ["AEGIS_READ_DSN"]
    kwargs = {}
    # Force IPv4 when host resolves to both IPv4 & IPv6 (Docker bridge networks often lack IPv6 routing)
    try:
        parsed = urlparse(dsn)
        host = parsed.hostname
        query = parse_qs(parsed.query)
        if host:
            ipv4_infos = socket.getaddrinfo(host, None, socket.AF_INET, socket.SOCK_STREAM)
            if ipv4_infos:
                kwargs["hostaddr"] = ipv4_infos[0][4][0]
                kwargs["host"] = host
        # If sslrootcert is a Windows path copied into a Linux container, use the container CA bundle
        cert_vals = query.get("sslrootcert")
        if cert_vals and cert_vals[0] and cert_vals[0] != "system" and not os.path.exists(cert_vals[0]):
            if os.path.exists("/etc/ssl/certs/ca-certificates.crt"):
                kwargs["sslrootcert"] = "/etc/ssl/certs/ca-certificates.crt"
            else:
                kwargs["sslrootcert"] = "system"
    except OSError:
        pass
    with psycopg.connect(dsn, connect_timeout=3,
                         options="-c statement_timeout=2000 -c default_transaction_read_only=on",
                         **kwargs) as conn:
        with conn.cursor() as cur:
            cur.execute("SET TRANSACTION READ ONLY")
            cur.execute("SET LOCAL search_path = pg_catalog")
            cur.execute("SET LOCAL TIME ZONE 'Asia/Kolkata'")
            cur.execute("SELECT current_user, set_config('aegis.uid', %s, true)", (uid,))
            require(cur.fetchone()[0] == "aegis_reader")
            cur.execute(*compiled)
            names = [c.name for c in cur.description]
            require(len(set(names)) == len(names))
            return [dict(zip(names, row)) for row in cur.fetchmany(LIMIT)]
