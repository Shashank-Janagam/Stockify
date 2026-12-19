"""Resume a stopped main experiment without overwriting completed records or ledger."""
import argparse, dataclasses, hashlib, json, os, sqlite3, sys, time
from pathlib import Path
from contextlib import closing
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
from runners.main_stage1 import plan, digest, out, manifest

def validate_pending(raw,jobs):
    if raw and not raw.endswith(b"\n"):
        raise ValueError("Incomplete last trace; manual review required")
    expected={j["trial_uid"]:j for j in jobs}
    recorded=set()
    for line in raw.splitlines():
        r=json.loads(line);uid=r["trial_uid"]
        if uid in recorded or uid not in expected:
            raise ValueError("Duplicate or unknown checkpoint UID")
        j=expected[uid]
        if r.get("extra",{}).get("account_slot")!=j["account_slot"] or r["task_id"]!=j["task_id"] or r["configuration"]!=j["configuration"] or r["seed"]!=j["seed"]:
            raise ValueError("Checkpoint differs from precommitted assignment")
        recorded.add(uid)
    return [j for j in jobs if j["trial_uid"] not in recorded],recorded

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("--dry-run",action="store_true")
    ap.add_argument("--recover-stopped-lock",action="store_true")
    ap.add_argument("--confirm-three-free-tier",action="store_true")
    ap.add_argument("--recover-provider-503",action="store_true")
    args=ap.parse_args()
    m,jobs=plan()
    raw=out/"raw_traces.jsonl";ledger=out/"requests.sqlite";lock=out/"run.lock"
    initial=raw.read_bytes();pending,recorded=validate_pending(initial,jobs)
    meta=json.loads((out/"metadata.json").read_text(encoding="utf-8"))
    assert meta["jobs"]==jobs and digest(manifest)==meta["selection_manifest_sha256"]
    for k,h in meta["prior_pilot_hashes"].items():
        if digest(root/k)!=h:raise SystemExit("Pilot source integrity mismatch")
    for name,h in meta["source_hashes"].items():
        if digest(root/"runners"/name)!=h:raise SystemExit("Original runner source changed: review required")
    with closing(sqlite3.connect(ledger)) as db:
        if db.execute("SELECT count(*) FROM details WHERE http IN (401,403,429)").fetchone()[0]:raise SystemExit("Unresolved quota/auth stop")
        last_id,last_at=db.execute("SELECT max(id),max(started) FROM timing").fetchone()
        recent=[r[0] for r in db.execute("SELECT http FROM details ORDER BY id DESC LIMIT 3")]
        existing=list(db.execute("SELECT trial,count(*),sum(CASE WHEN state='usage' THEN total ELSE 0 END),sum(CASE WHEN state!='usage' THEN 1 ELSE 0 END) FROM details GROUP BY trial"))
        interrupted=[{"trial_uid":uid,"prior_requests":count,"known_tokens":tokens,"unknown_requests":unknown} for uid,count,tokens,unknown in existing if uid not in recorded]
    print("Recorded",len(recorded),"pending",len(pending),"interrupted",interrupted,flush=True)
    if args.dry_run:return
    if not args.confirm_three_free_tier:raise SystemExit("Free-tier confirmation required")
    if not pending:return
    epoch=0
    if args.recover_provider_503:
        if recent!=[503,503,503] or time.time()-last_at<120:raise SystemExit("503 recovery requires three consecutive 503s and at least 120 seconds cooldown")
        epoch=last_id
    elif recent==[503,503,503]:raise SystemExit("Provider stop requires explicit cooldown recovery")
    from dotenv import dotenv_values
    env=dotenv_values(root.parent/"Aegis/.env")
    keys={"A":env.get("GEMINI_API_KEY1") or env.get("GEMINI_API_KEY"),"B":env.get("GEMINI_API_KEY2"),"C":env.get("GEMINI_API_KEY3")}
    assert all(keys.values()) and len(set(keys.values()))==3
    from runners.run_benchmark import _load_dataset,_framework_hashes,_git_commit_hash,_git_dirty,rescore_traces
    from runners.isolated_trial import run_isolated_trial
    current_hashes=_framework_hashes()
    changed=[k for k,v in meta["framework_hashes"].items() if current_hashes.get(k)!=v]
    if changed:raise SystemExit("Framework changed since main start: "+", ".join(changed))
    tasks={t.task_id:t for t in _load_dataset(m["dataset_path"]).tasks}
    resume_id=len(list(out.glob("resume_*.json")))+1
    if lock.exists():
        if not args.recover_stopped_lock:raise SystemExit("Existing lock; verify no benchmark process is active")
        lock.rename(out/f"paused_lock_{resume_id:03}")
    lock.touch(exist_ok=False)
    try:
        if raw.read_bytes()!=initial:raise SystemExit("Concurrent checkpoint change")
        info={"resume_id":resume_id,"prior_prefix_bytes":len(initial),"prior_prefix_sha256":hashlib.sha256(initial).hexdigest(),
            "prior_ledger_sha256":digest(ledger),"interrupted_attempts":interrupted,"pending_uids":[j["trial_uid"] for j in pending],
            "git_commit":_git_commit_hash(),"git_dirty":_git_dirty(),"framework_hashes":current_hashes,"resumer_sha256":digest(Path(__file__)),
            "policy":"same jobs, account slots, model, temperature, seed, deadline and limits; interrupted requests remain in ledger; incomplete trial retried from scratch",
            "free_tier_confirmation":"same three user-confirmed free-tier projects","provider_503_recovery_after_request_id":epoch,"cooldown_elapsed_seconds":round(time.time()-last_at) if epoch else None}
        with (out/f"resume_{resume_id:03}.json").open("x",encoding="utf-8") as f:json.dump(info,f,indent=2)
        os.environ.update(PAPERBULL_GUARD40="1",PAPERBULL_MAIN="1",PAPERBULL_FREE_RPM="10",
            PAPERBULL_RESUME_AFTER_ID=str(epoch),PAPERBULL_ACK_429_ID="0",AEGIS_LLM_PROVIDER="gemini",AEGIS_MODEL=m["model"])
        orphan={x["trial_uid"]:x for x in interrupted}
        with raw.open("a",encoding="utf-8") as f:
            for j in pending:
                with closing(sqlite3.connect(ledger)) as db:
                    if db.execute("SELECT count(*) FROM details WHERE http IN (401,403,429)").fetchone()[0]:
                        print("Quota/auth stop",flush=True);break
                slot=j["account_slot"];key=keys[slot]
                os.environ.update(GEMINI_API_KEY=key,PAPERBULL_FREE_KEY_SHA256=hashlib.sha256(key.encode()).hexdigest(),PAPERBULL_ACCOUNT_SLOT=slot)
                tr=run_isolated_trial(j["configuration"],tasks[j["task_id"]],j["repetition"],m["model"],m["temperature"],j["seed"],m["timeout_seconds"],False,j["trial_uid"])
                tr.extra={**(tr.extra or {}),"account_slot":slot,"protocol":"main_stage1_100","resume_id":resume_id}
                if j["trial_uid"] in orphan:tr.extra["interrupted_prior_attempt"]=orphan[j["trial_uid"]]
                if tr.error_message:
                    for secret in keys.values():tr.error_message=tr.error_message.replace(secret,"[REDACTED]")
                f.write(json.dumps(dataclasses.asdict(tr),default=str)+"\n");f.flush();os.fsync(f.fileno())
                print(slot,tr.trial_uid,tr.status,flush=True)
                if any(x in (tr.error_message or "") for x in ["Main benchmark request/token limit","Main benchmark account request limit","Verified benchmark","Provider quota/auth stop","Repeated provider 503 stop"]):break
        assert raw.read_bytes().startswith(initial)
        assert all(digest(root/k)==h for k,h in meta["prior_pilot_hashes"].items())
        rescore_traces(str(raw),m["dataset_path"],str(out/f"scored_resume_{resume_id:03}"))
    finally:lock.unlink(missing_ok=True)

if __name__=="__main__":main()
