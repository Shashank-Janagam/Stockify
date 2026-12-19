"""Main free-tier benchmark: shared global pacing and usage-aware limit."""
import os, time, sqlite3
from pathlib import Path
from contextlib import closing
from runners import guard40 as guard

DB=Path(__file__).resolve().parents[1]/"results/main_stage1_100/requests.sqlite"
MAX_REQUESTS=600
MAX_ACCOUNT_REQUESTS=200
MAX_TOKEN_BOUND=4_000_000

def reserve(amount):
    if type(amount) is not int or amount<=0:
        raise ValueError("Invalid request reservation")
    rpm=int(os.environ.get("PAPERBULL_FREE_RPM","10"))
    if not 1<=rpm<=30:
        raise ValueError("Invalid rate cap")
    began=time.monotonic()
    while True:
        with closing(sqlite3.connect(DB,timeout=10)) as db, db:
            db.execute("CREATE TABLE IF NOT EXISTS calls(cost INTEGER, settled INTEGER)")
            db.execute("CREATE TABLE IF NOT EXISTS details(id INTEGER PRIMARY KEY, trial TEXT, reserved INTEGER, state TEXT, http INTEGER, prompt INTEGER, total INTEGER, started TEXT DEFAULT CURRENT_TIMESTAMP)")
            db.execute("CREATE TABLE IF NOT EXISTS pacing(at REAL)")
            db.execute("CREATE TABLE IF NOT EXISTS timing(id INTEGER PRIMARY KEY, account_slot TEXT, pacing_seconds REAL, started REAL, finished REAL)")
            db.execute("BEGIN IMMEDIATE")
            if db.execute("SELECT count(*) FROM details WHERE http IN (401,403) OR (http=429 AND id>?)",(int(os.environ.get("PAPERBULL_ACK_429_ID","0")),)).fetchone()[0]:
                raise RuntimeError("Provider quota/auth stop: manual review required")
            slot=os.environ.get("PAPERBULL_ACCOUNT_SLOT")
            if slot not in ("A","B","C"):raise RuntimeError("Unrecognized benchmark account slot")
            if db.execute("SELECT count(*) FROM timing WHERE account_slot=?",(slot,)).fetchone()[0]>=MAX_ACCOUNT_REQUESTS:
                raise RuntimeError("Main benchmark account request limit reached")
            count,bound=db.execute("SELECT count(*),coalesce(sum(CASE WHEN state='usage' AND total IS NOT NULL THEN total*3 ELSE reserved END),0) FROM details").fetchone()
            if count>=MAX_REQUESTS or (bound+amount)//3>MAX_TOKEN_BOUND:
                raise RuntimeError("Main benchmark request/token limit reached")
            last=db.execute("SELECT max(at) FROM pacing").fetchone()[0]
            now=time.time()
            recent=[r[0] for r in db.execute("SELECT http FROM details WHERE id>? ORDER BY id DESC LIMIT 3",(int(os.environ.get("PAPERBULL_RESUME_AFTER_ID","0")),))]
            consecutive=0
            for code in recent:
                if code!=503: break
                consecutive+=1
            if consecutive>=3:
                raise RuntimeError("Repeated provider 503 stop: manual review required")
            interval=max(60/rpm, min(15,2**consecutive*2) if consecutive else 0)
            wait=max(0,interval-(now-last)) if last is not None else 0
            if wait<=0:
                key=db.execute("INSERT INTO calls VALUES (?,0)",(amount,)).lastrowid
                db.execute("INSERT INTO details(id,trial,reserved,state) VALUES(?,?,?,?)",(key,os.environ.get("PILOT_TRIAL_ID"),amount,"inflight"))
                db.execute("INSERT INTO pacing VALUES (?)",(now,))
                db.execute("INSERT INTO timing(id,account_slot,pacing_seconds,started) VALUES(?,?,?,?)",(key,os.environ.get("PAPERBULL_ACCOUNT_SLOT"),time.monotonic()-began,now))
                return key
        time.sleep(wait)

def install():
    original_annotate=guard.annotate
    def annotate(key,state,http=None,prompt=None,total=None):
        original_annotate(key,state,http,prompt,total)
        with closing(sqlite3.connect(DB,timeout=10)) as db, db:
            db.execute("UPDATE timing SET finished=? WHERE id=?",(time.time(),key))
    guard.annotate=annotate
    import hashlib
    from dotenv import load_dotenv
    load_dotenv(Path(__file__).resolve().parents[2]/"Aegis/.env")
    key=os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")
    expected=os.getenv("PAPERBULL_FREE_KEY_SHA256")
    if not key or not expected or hashlib.sha256(key.encode()).hexdigest()!=expected:
        raise RuntimeError("Verified benchmark API key mismatch")
    guard.DB=DB
    guard.reserve=reserve
    import httpx
    send=httpx.HTTPTransport.handle_request
    def verified_transport(self,request):
        actual=request.headers.get("x-goog-api-key") or request.url.params.get("key")
        if not actual or hashlib.sha256(actual.encode()).hexdigest()!=expected:
            raise RuntimeError("Verified benchmark transport key mismatch")
        return send(self,request)
    httpx.HTTPTransport.handle_request=verified_transport
    guard.install()
