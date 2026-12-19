"""Single pilot only. Reserve before each HTTP request, including retries."""
import socket, sqlite3, json, threading, os, sys
from pathlib import Path
from contextlib import closing
DB=Path(__file__).resolve().parents[1]/'results/adaptive_live_40/requests.sqlite'
LIMIT=2400000 # ten-millionths USD, leaving a cent margin
def reserve(amount):
    with closing(sqlite3.connect(DB,timeout=10)) as db, db:
        db.execute('CREATE TABLE IF NOT EXISTS calls(cost INTEGER, settled INTEGER)')
        db.execute('BEGIN IMMEDIATE')
        if db.execute('SELECT coalesce(sum(cost),0) FROM calls').fetchone()[0]+amount>LIMIT:
            raise RuntimeError('Pilot budget exhausted')
        key=db.execute("INSERT INTO calls VALUES (?,0)",(amount,)).lastrowid
        db.execute("CREATE TABLE IF NOT EXISTS details(id INTEGER PRIMARY KEY, trial TEXT, reserved INTEGER, state TEXT, http INTEGER, prompt INTEGER, total INTEGER, started TEXT DEFAULT CURRENT_TIMESTAMP)")
        db.execute("INSERT INTO details(id,trial,reserved,state) VALUES(?,?,?,?)",(key,os.environ.get("PILOT_TRIAL_ID"),amount,"inflight"))
        return key

def annotate(key,state,http=None,prompt=None,total=None):
    with closing(sqlite3.connect(DB,timeout=10)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        if state=="usage":
            if not (type(total) is int and type(prompt) is int and total>=prompt>0):
                raise ValueError("invalid token counts")
            db.execute("UPDATE calls SET cost=?,settled=1 WHERE rowid=? AND settled=0",(3*prompt+25*(total-prompt),key))
        db.execute("UPDATE details SET state=?,http=?,prompt=?,total=? WHERE id=? AND state='inflight'",(state,http,prompt,total,key))


def install():
    import httpx
    original=httpx.HTTPTransport.handle_request
    local=threading.local()
    pair_code=getattr(socket.socketpair,"__code__",None)
    def audit(event,args):
        if event=='socket.connect' and not getattr(local,'allowed',False):
            # Windows implements socketpair via a private ephemeral listener.
            frame=sys._getframe(1)
            if os.name=="nt" and frame.f_code is pair_code:
                listener=frame.f_locals.get("lsock")
                if (listener is not None and args[0] is frame.f_locals.get("csock")
                        and args[1][0] in ("127.0.0.1","::1")
                        and args[1][:2]==listener.getsockname()[:2]):
                    return
            raise RuntimeError("ISOLATION_VIOLATION: unexpected network transport")
    sys.addaudithook(audit)
    def guarded(self,request):
        url=request.url
        if url.scheme!='https' or url.host!='generativelanguage.googleapis.com' or url.port not in (None,443) or not url.path.endswith('/models/gemini-3.5-flash-lite:generateContent'):
            raise RuntimeError('ISOLATION_VIOLATION: unexpected destination or operation')
        obj=json.loads(request.read())
        if any(set(t)-{'functionDeclarations','function_declarations'} for t in obj.get('tools',[])):
            raise RuntimeError('External tools disabled')
        gen=obj.setdefault('generationConfig',{})
        gen['maxOutputTokens']=min(int(gen.get('maxOutputTokens') or 4096),4096)
        raw=json.dumps(obj,ensure_ascii=False).encode()
        amount=3*(len(raw)+2048)+25*gen['maxOutputTokens']
        headers=dict(request.headers)
        headers['content-length']=str(len(raw))
        req=httpx.Request(request.method,url,headers=headers,content=raw,extensions=request.extensions)
        key=reserve(amount)
        local.allowed=True
        try:
            response=original(self,req)
            response.read()
        except Exception as exc:
            annotate(key,"transport:"+type(exc).__name__)
            raise
        finally:
            local.allowed=False
        code=response.status_code
        try:
            body=response.json()
            usage=body.get("usageMetadata") or {} if isinstance(body,dict) else {}
            total=usage.get("totalTokenCount")
            prompt=usage.get("promptTokenCount")
        except (ValueError,AttributeError):
            annotate(key,"invalid_response",code)
        else:
            if type(total) is int and type(prompt) is int and total>=prompt>0:
                annotate(key,"usage",code,prompt,total)
            else:
                annotate(key,"http_error" if code>=400 else "missing_usage",code)
        return response
    httpx.HTTPTransport.handle_request=guarded
