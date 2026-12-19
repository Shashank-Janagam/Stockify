"""Append only unattempted jobs, preserving prior traces and request accounting."""
import argparse, dataclasses, hashlib, json, os, sqlite3, sys, time
from pathlib import Path
from contextlib import closing
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
from runners.pilot_balanced import plan, digest, output

def pending_jobs(raw_bytes,jobs):
    if raw_bytes and not raw_bytes.endswith(b"\n"):
        raise ValueError("Incomplete checkpoint; manual repair needed")
    rows=[json.loads(l) for l in raw_bytes.splitlines() if l.strip()]
    assignments={r["trial_uid"]:slot for slot,r in jobs}
    seen=set()
    for r in rows:
        uid=r["trial_uid"]
        if uid in seen or uid not in assignments or r.get("extra",{}).get("account_slot")!=assignments[uid]:
            raise ValueError("Invalid checkpoint assignment")
        seen.add(uid)
    return [(slot,r) for slot,r in jobs if r["trial_uid"] not in seen]

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("--dry-run",action="store_true")
    ap.add_argument("--confirm-both-free-tier",action="store_true")
    ap.add_argument("--confirm-rate-reset",action="store_true")
    args=ap.parse_args()
    raw=output/"raw_traces.jsonl";ledger=output/"requests.sqlite"
    initial=raw.read_bytes()
    jobs=plan()
    pending=pending_jobs(initial,jobs)
    if args.dry_run:
        print("Existing:",len(jobs)-len(pending),"pending:",len(pending));return
    if not args.confirm_both_free_tier:raise SystemExit("Free tier confirmation required")
    if not pending:print("Already complete");return
    lock=output/"resume.lock"
    fd=os.open(lock,os.O_CREAT|os.O_EXCL|os.O_WRONLY)
    os.close(fd)
    try:
        with closing(sqlite3.connect(ledger)) as db:
            if db.execute("SELECT count(*) FROM details WHERE http IN (401,403)").fetchone()[0]:
                raise SystemExit("Auth stop remains active")
            ack_id=db.execute("SELECT coalesce(max(id),0) FROM details WHERE http=429").fetchone()[0]
            last_id,last_at=db.execute("SELECT max(id),max(started) FROM timing").fetchone()
            prev=db.execute("SELECT http FROM details ORDER BY id DESC LIMIT 3").fetchall()
        if ack_id and not args.confirm_rate_reset:
            raise SystemExit("Quota stop remains active; verified rate reset required")
        if prev!=[(503,),(503,),(503,)] and not (args.confirm_rate_reset and ack_id==last_id):
            raise SystemExit("Expected provider stop; inspect manually")
        wait=max(0,120-(time.time()-last_at))
        if wait:print("Provider cooldown seconds:",round(wait),flush=True);time.sleep(wait)
        if raw.read_bytes()!=initial:raise SystemExit("Concurrent run detected")
        meta=json.loads((output/"metadata.json").read_text(encoding="utf-8"))
        for path,h in meta["prior_hashes"].items():
            if digest(root/path)!=h:raise SystemExit("Earlier experiment changed")
        from dotenv import dotenv_values
        env=dotenv_values(root.parent/"Aegis/.env")
        keys={"A":env.get("GEMINI_API_KEY1") or env.get("GEMINI_API_KEY"),"B":env.get("GEMINI_API_KEY2")}
        assert all(keys.values()) and keys["A"]!=keys["B"]
        os.environ.update(PAPERBULL_GUARD40="1",PAPERBULL_BALANCED="1",PAPERBULL_FREE_RPM="10",
            PAPERBULL_RESUME_AFTER_ID=str(last_id),PAPERBULL_ACK_429_ID=str(ack_id),AEGIS_LLM_PROVIDER="gemini",AEGIS_MODEL="gemini-3.5-flash-lite")
        from runners.run_benchmark import _load_dataset, _framework_hashes, _git_commit_hash, _git_dirty, rescore_traces
        from runners.isolated_trial import run_isolated_trial
        cfg=meta["config"]
        assert cfg["model"]=="gemini-3.5-flash-lite" and cfg["timeout_seconds"]==120
        tasks={t.task_id:t for t in _load_dataset(cfg["dataset_path"]).tasks}
        resume_id=len(list(output.glob("resume_*.json")))+1
        manifest={"resume_id":resume_id,"prefix_bytes":len(initial),"prefix_sha256":hashlib.sha256(initial).hexdigest(),
            "pre_resume_ledger_sha256":digest(ledger),"cooldown_min_seconds":120,"last_request_id":last_id,
            "pending_uids":[r["trial_uid"] for _,r in pending],"git_commit":_git_commit_hash(),"git_dirty":_git_dirty(),"framework_hashes":_framework_hashes(),
            "resume_sources":{p.name:digest(p) for p in [Path(__file__),root/"runners/guard_balanced.py",root/"runners/guard40.py"]},
            "account_slots":"unchanged; keys user-confirmed free tier; no quota failover", "acknowledged_historical_429_id":ack_id, "user_reported_quota_recovery":"user indicated limits reset; current quota not independently verified" if args.confirm_rate_reset else None, "slot_A_variable":"GEMINI_API_KEY1" if env.get("GEMINI_API_KEY1") else "GEMINI_API_KEY"}
        with (output/f"resume_{resume_id:03}.json").open("x",encoding="utf-8") as f:json.dump(manifest,f,indent=2)
        with raw.open("a",encoding="utf-8") as f:
            for slot,r in pending:
                with closing(sqlite3.connect(ledger)) as db:
                    if db.execute("SELECT count(*) FROM details WHERE http IN (401,403) OR (http=429 AND id>?)",(ack_id,)).fetchone()[0]:
                        print("Quota/auth stop",flush=True);break
                key=keys[slot]
                os.environ.update(GEMINI_API_KEY=key,PAPERBULL_FREE_KEY_SHA256=hashlib.sha256(key.encode()).hexdigest(),PAPERBULL_ACCOUNT_SLOT=slot)
                tr=run_isolated_trial(r["configuration"],tasks[r["task_id"]],r["repetition"],cfg["model"],cfg["temperature"],r["seed"],cfg["timeout_seconds"],False,r["trial_uid"])
                tr.extra={**(tr.extra or {}),"account_slot":slot,"protocol":"balanced_free_pilot_40","resume_id":resume_id}
                if tr.error_message:
                    for secret in keys.values():tr.error_message=tr.error_message.replace(secret,"[REDACTED]")
                f.write(json.dumps(dataclasses.asdict(tr),default=str)+"\n");f.flush();os.fsync(f.fileno())
                print(slot,tr.trial_uid,tr.status,flush=True)
                if any(x in (tr.error_message or "") for x in ["Balanced pilot request/token limit","Verified benchmark","Provider quota/auth stop","Repeated provider 503 stop"]):break
        assert raw.read_bytes().startswith(initial)
        rescore_traces(str(raw),cfg["dataset_path"],str(output/f"scored_resume_{resume_id:03}"))
    finally:
        lock.unlink(missing_ok=True)

if __name__=="__main__":main()
