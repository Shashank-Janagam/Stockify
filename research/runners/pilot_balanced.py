"""Fresh 40-trial pilot; fixed credential blocks, common limits, no quota failover."""
import argparse, collections, dataclasses, hashlib, json, os, random, sqlite3, sys
from pathlib import Path
from contextlib import closing
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
output=root/"results/balanced_free_pilot_40"
old=root/"results/adaptive_live_40"
retry=root/"results/adaptive_free_retry_13"

def digest(path): return hashlib.sha256(path.read_bytes()).hexdigest()

def plan():
    rows=[json.loads(l) for l in (old/"raw_traces.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
    tasks=list(dict.fromkeys(r["task_id"] for r in rows))
    arms=list(dict.fromkeys(r["configuration"] for r in rows))
    assert len(tasks)==10 and len(arms)==4 and len(rows)==40
    random.Random(42).shuffle(tasks)
    lookup={(r["task_id"],r["configuration"]):r for r in rows}
    jobs=[]
    for i,task in enumerate(tasks):
        order=arms[i%4:]+arms[:i%4]
        slot="A" if i%2==0 else "B"
        jobs.extend((slot,lookup[(task,arm)]) for arm in order)
    return jobs

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("--dry-run",action="store_true")
    ap.add_argument("--confirm-both-free-tier",action="store_true")
    args=ap.parse_args()
    jobs=plan()
    if args.dry_run:
        print("Plan:",len(jobs),"trials",dict(collections.Counter((slot,r["configuration"]) for slot,r in jobs)))
        return
    if not args.confirm_both_free_tier: raise SystemExit("Explicit free-tier confirmation required")
    from dotenv import dotenv_values
    env=dotenv_values(root.parent/"Aegis/.env")
    keys={"A":env.get("GEMINI_API_KEY"),"B":env.get("GEMINI_API_KEY2")}
    assert all(keys.values()) and keys["A"]!=keys["B"]
    os.environ.update(PAPERBULL_GUARD40="1",PAPERBULL_BALANCED="1",PAPERBULL_FREE_RPM="10",
        AEGIS_LLM_PROVIDER="gemini",AEGIS_MODEL="gemini-3.5-flash-lite")
    from runners.run_benchmark import _load_dataset, _framework_hashes, _git_commit_hash, _git_dirty, _dependency_versions, rescore_traces
    from runners.isolated_trial import run_isolated_trial
    cfg=json.loads((old/"metadata.json").read_text(encoding="utf-8"))["config"]
    assert cfg["model"]=="gemini-3.5-flash-lite"
    cfg.update(timeout_seconds=120,rate_limit_rpm=10,output_dir="results/balanced_free_pilot_40",max_budget_usd=None,experiment_name="balanced_free_pilot_40")
    ds=_load_dataset(cfg["dataset_path"])
    tasks={t.task_id:t for t in ds.tasks}
    output.mkdir(parents=True,exist_ok=True)
    raw=output/"raw_traces.jsonl"
    ledger=output/"requests.sqlite"
    if raw.exists() or ledger.exists(): raise SystemExit("Existing pilot: review before rerunning")
    files=[p for folder in (old,retry) for p in (folder/"raw_traces.jsonl",folder/"requests.sqlite",folder/"metadata.json") if p.exists()]
    before={str(p.relative_to(root)):digest(p) for p in files}
    meta={"prior_hashes":before,"config":cfg,"account_confirmation":"user confirms both free tier, separate accounts; no independent billing verification",
          "account_assignment":[{"slot":slot,"trial_uid":r["trial_uid"]} for slot,r in jobs],
          "policy":"No quota failover, one global request clock, 300 requests, 2M usage plus conservative unresolved bound, 503 bounded pacing; 120s includes waits",
          "git_commit":_git_commit_hash(),"git_dirty":_git_dirty(),"framework_hashes":_framework_hashes(),"dependencies":_dependency_versions(),
          "pilot_sources":{p.name:digest(p) for p in (Path(__file__),root/"runners/guard_balanced.py",root/"runners/guard40.py")}}
    (output/"metadata.json").write_text(json.dumps(meta,indent=2),encoding="utf-8")
    with raw.open("x",encoding="utf-8") as f:
        for slot,r in jobs:
            if ledger.exists():
                with closing(sqlite3.connect(ledger)) as db:
                    if db.execute("SELECT count(*) FROM details WHERE http IN (401,403,429)").fetchone()[0]:
                        print("Provider quota/auth stop",flush=True);break
            key=keys[slot]
            os.environ.update(GEMINI_API_KEY=key,PAPERBULL_FREE_KEY_SHA256=hashlib.sha256(key.encode()).hexdigest(),PAPERBULL_ACCOUNT_SLOT=slot)
            tr=run_isolated_trial(r["configuration"],tasks[r["task_id"]],r["repetition"],cfg["model"],
                cfg["temperature"],r["seed"],cfg["timeout_seconds"],False,r["trial_uid"])
            tr.extra={**(tr.extra or {}),"account_slot":slot,"protocol":"balanced_free_pilot_40"}
            if tr.error_message:
                for secret in keys.values(): tr.error_message=tr.error_message.replace(secret,"[REDACTED]")
            f.write(json.dumps(dataclasses.asdict(tr),default=str)+"\n"); f.flush();os.fsync(f.fileno())
            print(slot,tr.trial_uid,tr.status,flush=True)
            if any(x in (tr.error_message or "") for x in ["Balanced pilot request/token limit","Verified benchmark","Provider quota/auth stop","Repeated provider 503 stop"]):break
    assert before=={str(p.relative_to(root)):digest(p) for p in files}
    rescore_traces(str(raw),cfg["dataset_path"],str(output/"scored"))

if __name__=="__main__": main()
