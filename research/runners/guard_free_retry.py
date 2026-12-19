"""Free-tier retry only: isolated ledger, global request cap and pacing."""
import os, time, sqlite3
from pathlib import Path
from contextlib import closing
from runners import guard40 as guard

DB=Path(__file__).resolve().parents[1]/"results/adaptive_free_retry_13/requests.sqlite"
MAX_REQUESTS=120
MAX_TOKEN_BOUND=2_000_000

def reserve(amount):
    if type(amount) is not int or amount<=0:
        raise ValueError("Invalid request reservation")
    rpm=int(os.environ.get("PAPERBULL_FREE_RPM","10"))
    if not 1<=rpm<=30:
        raise ValueError("Invalid rate cap")
    while True:
        with closing(sqlite3.connect(DB,timeout=10)) as db, db:
            db.execute("CREATE TABLE IF NOT EXISTS calls(cost INTEGER, settled INTEGER)")
            db.execute("CREATE TABLE IF NOT EXISTS details(id INTEGER PRIMARY KEY, trial TEXT, reserved INTEGER, state TEXT, http INTEGER, prompt INTEGER, total INTEGER, started TEXT DEFAULT CURRENT_TIMESTAMP)")
            db.execute("CREATE TABLE IF NOT EXISTS pacing(at REAL)")
            db.execute("BEGIN IMMEDIATE")
            if db.execute("SELECT count(*) FROM details WHERE http IN (401,403,429)").fetchone()[0]:
                raise RuntimeError("Provider quota/auth stop: manual review required")
            count,bound=db.execute("SELECT count(*),coalesce(sum(reserved),0) FROM details").fetchone()
            if count>=MAX_REQUESTS or (bound+amount)//3>MAX_TOKEN_BOUND:
                raise RuntimeError("Free retry request/token limit reached")
            last=db.execute("SELECT max(at) FROM pacing").fetchone()[0]
            now=time.time()
            wait=max(0,60/rpm-(now-last)) if last is not None else 0
            if wait<=0:
                key=db.execute("INSERT INTO calls VALUES (?,0)",(amount,)).lastrowid
                db.execute("INSERT INTO details(id,trial,reserved,state) VALUES(?,?,?,?)",(key,os.environ.get("PILOT_TRIAL_ID"),amount,"inflight"))
                db.execute("INSERT INTO pacing VALUES (?)",(now,))
                return key
        time.sleep(wait)

def install():
    import hashlib
    from dotenv import load_dotenv
    load_dotenv(Path(__file__).resolve().parents[2]/"Aegis/.env")
    key=os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")
    expected=os.getenv("PAPERBULL_FREE_KEY_SHA256")
    if not key or not expected or hashlib.sha256(key.encode()).hexdigest()!=expected:
        raise RuntimeError("Verified Stockify API key mismatch")
    guard.DB=DB
    guard.reserve=reserve
    import httpx
    send=httpx.HTTPTransport.handle_request
    def verified_transport(self,request):
        actual=request.headers.get("x-goog-api-key") or request.url.params.get("key")
        if not actual or hashlib.sha256(actual.encode()).hexdigest()!=expected:
            raise RuntimeError("Verified Stockify transport key mismatch")
        return send(self,request)
    httpx.HTTPTransport.handle_request=verified_transport
    guard.install()
