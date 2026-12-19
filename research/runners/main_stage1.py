"""Precommitted 25-task, four-arm main experiment on three fixed credential blocks."""
import argparse, collections, dataclasses, hashlib, json, os, sqlite3, sys
from pathlib import Path
from contextlib import closing
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
out=root/"results/main_stage1_100"
manifest=root/"configs/reduced_main_plan.json"

def digest(p): return hashlib.sha256(p.read_bytes()).hexdigest()

def plan():
    m=json.loads(manifest.read_text(encoding="utf-8"))
    ids=m["stage1_task_ids"]; arms=m["configurations"]
    assert len(ids)==len(set(ids))==25 and len(arms)==len(set(arms))==4
    assert not set(ids)&set(m["excluded_pilot_ids"])
    assert digest(root/m["dataset_path"])==m["dataset_sha256"]
    jobs=[]
    for i,tid in enumerate(ids):
        slot="ABC"[i%3]
        for arm in arms[i%4:]+arms[:i%4]:
            jobs.append({"account_slot":slot,"task_id":tid,"configuration":arm,"repetition":1,"seed":m["seed_by_repetition"][0],"trial_uid":f"{arm}::{tid}::rep1"})
    assert len({j["trial_uid"] for j in jobs})==100
    return m,jobs

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("--dry-run",action="store_true")
    ap.add_argument("--confirm-three-free-tier",action="store_true")
    args=ap.parse_args()
    m,jobs=plan()
    if args.dry_run:
        print("Planned",len(jobs),"trials; counts:",dict(collections.Counter((j["account_slot"],j["configuration"]) for j in jobs)));return
    if not args.confirm_three_free_tier:raise SystemExit("Explicit free-tier confirmation required")
    from dotenv import dotenv_values
    env=dotenv_values(root.parent/"Aegis/.env")
    keys={"A":env.get("GEMINI_API_KEY1") or env.get("GEMINI_API_KEY"),"B":env.get("GEMINI_API_KEY2"),"C":env.get("GEMINI_API_KEY3")}
    assert all(keys.values()) and len(set(keys.values()))==3
    os.environ.update(PAPERBULL_GUARD40="1",PAPERBULL_MAIN="1",PAPERBULL_FREE_RPM="10",
        PAPERBULL_RESUME_AFTER_ID="0",PAPERBULL_ACK_429_ID="0",AEGIS_LLM_PROVIDER="gemini",AEGIS_MODEL=m["model"])
    from runners.run_benchmark import _load_dataset,_framework_hashes,_git_commit_hash,_git_dirty,_dependency_versions,rescore_traces
    from runners.isolated_trial import run_isolated_trial
    tasks={t.task_id:t for t in _load_dataset(m["dataset_path"]).tasks}
    assert set(j["task_id"] for j in jobs)<=set(tasks)
    pilot=root/"results/balanced_free_pilot_40"
    prior_files=[pilot/"raw_traces.jsonl",pilot/"requests.sqlite",pilot/"metadata.json"]
    prior={str(p.relative_to(root)):digest(p) for p in prior_files}
    # New output only. Checkpoints are appended and flushed after each trial.
    out.mkdir(parents=True,exist_ok=False)
    raw=out/"raw_traces.jsonl";ledger=out/"requests.sqlite";lock=out/"run.lock"; lock.touch(exist_ok=False)
    meta={"protocol":"main_stage1_100","selection_manifest_sha256":digest(manifest),"prior_pilot_hashes":prior,
        "dataset_sha256":m["dataset_sha256"],"jobs":jobs,"model":m["model"],"temperature":m["temperature"],"timeout_seconds":m["timeout_seconds"],
        "account_confirmation":"user confirms three separate free-tier projects; no independent billing verification; fixed balanced blocks; no key switching on quota exhaustion",
        "rate_policy":{"global_rpm":10,"max_requests":600,"max_per_slot":200,"token_usage_plus_unresolved_upper_bound":4000000,"stop_on_429_or_auth":True,"stop_on_three_consecutive_503":True},
        "git_commit":_git_commit_hash(),"git_dirty":_git_dirty(),"framework_hashes":_framework_hashes(),"dependencies":_dependency_versions(),
        "source_hashes":{p.name:digest(p) for p in [Path(__file__),root/"runners/guard_main.py",root/"runners/guard40.py"]}}
    (out/"metadata.json").write_text(json.dumps(meta,indent=2),encoding="utf-8")
    try:
        with raw.open("x",encoding="utf-8") as f:
            for j in jobs:
                if ledger.exists():
                    with closing(sqlite3.connect(ledger)) as db:
                        if db.execute("SELECT count(*) FROM details WHERE http IN (401,403,429)").fetchone()[0]:
                            print("Quota/auth stop",flush=True);break
                slot=j["account_slot"];key=keys[slot]
                os.environ.update(GEMINI_API_KEY=key,PAPERBULL_FREE_KEY_SHA256=hashlib.sha256(key.encode()).hexdigest(),PAPERBULL_ACCOUNT_SLOT=slot)
                tr=run_isolated_trial(j["configuration"],tasks[j["task_id"]],j["repetition"],m["model"],m["temperature"],j["seed"],m["timeout_seconds"],False,j["trial_uid"])
                tr.extra={**(tr.extra or {}),"account_slot":slot,"protocol":"main_stage1_100"}
                if tr.error_message:
                    for secret in keys.values():tr.error_message=tr.error_message.replace(secret,"[REDACTED]")
                f.write(json.dumps(dataclasses.asdict(tr),default=str)+"\n");f.flush();os.fsync(f.fileno())
                print(slot,tr.trial_uid,tr.status,flush=True)
                if any(x in (tr.error_message or "") for x in ["Main benchmark request/token limit","Main benchmark account request limit","Verified benchmark","Provider quota/auth stop","Repeated provider 503 stop"]):break
        assert prior=={str(p.relative_to(root)):digest(p) for p in prior_files}
        rescore_traces(str(raw),m["dataset_path"],str(out/"scored"))
    finally:
        lock.unlink(missing_ok=True)

if __name__=="__main__":main()
