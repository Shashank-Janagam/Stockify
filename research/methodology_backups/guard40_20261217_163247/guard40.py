"""Single pilot only. Reserve before each HTTP request, including retries."""
import sqlite3, json, threading, os, sys
from pathlib import Path
DB=Path(__file__).resolve().parents[1]/'results/adaptive_live_40/requests.sqlite'
LIMIT=2400000 # ten-millionths USD, leaving a cent margin
def reserve(amount):
    with sqlite3.connect(DB,timeout=10) as db:
        db.execute('CREATE TABLE IF NOT EXISTS calls(cost INTEGER, settled INTEGER)')
        db.execute('BEGIN IMMEDIATE')
        if db.execute('SELECT coalesce(sum(cost),0) FROM calls').fetchone()[0]+amount>LIMIT:
            raise RuntimeError('Pilot budget exhausted')
        return db.execute('INSERT INTO calls VALUES (?,0)',(amount,)).lastrowid

def install():
    import httpx
    original=httpx.HTTPTransport.handle_request
    local=threading.local()
    def audit(event,args):
        if event=='socket.connect' and not getattr(local,'allowed',False):
            raise RuntimeError('ISOLATION_VIOLATION: unexpected network transport')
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
        finally:
            local.allowed=False
        if response.status_code==200:
            usage=response.json().get('usageMetadata') or {}
            total=usage.get('totalTokenCount')
            prompt=usage.get('promptTokenCount')
            if isinstance(total,int) and isinstance(prompt,int) and total>=prompt>0:
                with sqlite3.connect(DB) as db:
                    db.execute('UPDATE calls SET cost=?, settled=1 WHERE rowid=?',(3*prompt+25*(total-prompt),key))
        return response
    httpx.HTTPTransport.handle_request=guarded
