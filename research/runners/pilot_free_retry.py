"""Retry only budget-interrupted trials. Preserve first attempts and provenance."""
import argparse, dataclasses, hashlib, json, os, sys, sqlite3
from contextlib import closing
from pathlib import Path
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
original=root/"results/adaptive_live_40"
output=root/"results/adaptive_free_retry_13"

def digest(p): return hashlib.sha256(p.read_bytes()).hexdigest()

def plan():
    rows=[json.loads(line) for line in (original/"raw_traces.jsonl").read_text(encoding="utf-8").splitlines() if line.strip()]
    assert len(rows)==40 and len({r["trial_uid"] for r in rows})==40
    retry=[r for r in rows if r["status"]=="error" and r.get("error_message")=="Pilot budget exhausted"]
    assert len(retry)==13
    return retry

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--confirm-key-suffix")
    parser.add_argument("--rpm",type=int,default=10)
    parser.add_argument("--dry-run",action="store_true")
    args=parser.parse_args()
    retry=plan()
    if args.dry_run:
        print("Planned retries:",len(retry),*[r["trial_uid"] for r in retry],sep="\n")
        return
    if not args.confirm_key_suffix or not 1<=args.rpm<=30:
        raise SystemExit("Confirm verified free-tier key suffix and rate cap first")
    from dotenv import load_dotenv
    load_dotenv(root.parent/"Aegis/.env")
    key=os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")
    if not key or not key.endswith(args.confirm_key_suffix):
        raise SystemExit("Configured key suffix mismatch")
    os.environ.update(PAPERBULL_GUARD40="1",PAPERBULL_FREE_RETRY="1",
        PAPERBULL_FREE_RPM=str(args.rpm),PAPERBULL_FREE_KEY_SHA256=hashlib.sha256(key.encode()).hexdigest(),
        AEGIS_LLM_PROVIDER="gemini",AEGIS_MODEL="gemini-3.5-flash-lite")
    from runners.run_benchmark import _load_dataset, _framework_hashes, _git_commit_hash, _git_dirty, _dependency_versions, rescore_traces
    from runners.isolated_trial import run_isolated_trial
    cfg=json.loads((original/"metadata.json").read_text(encoding="utf-8"))["config"]
    assert cfg["model"]=="gemini-3.5-flash-lite" and not cfg["use_mock_llm"]
    ds=_load_dataset(cfg["dataset_path"])
    tasks={t.task_id:t for t in ds.tasks}
    output.mkdir(parents=True,exist_ok=True)
    raw=output/"raw_traces.jsonl"
    ledger=output/"requests.sqlite"
    if raw.exists() or ledger.exists():
        raise SystemExit("Retry already exists: review before another run")
    source_hashes={p.name:digest(p) for p in [original/"raw_traces.jsonl",original/"requests.sqlite",original/"metadata.json"]}
    meta={"original":source_hashes,"config":cfg,"mode":"free tier user confirmed, theoretical list-price cost",
        "retry_uids":[r["trial_uid"] for r in retry],"request_rpm":args.rpm,"max_requests":120,
        "estimated_token_upper_bound":2_000_000,"git_commit":_git_commit_hash(),"git_dirty":_git_dirty(),
        "framework_hashes":_framework_hashes(),"dependencies":_dependency_versions(),
        "retry_sources":{p.name:digest(p) for p in [Path(__file__),root/"runners/guard_free_retry.py",root/"runners/guard40.py"]}}
    (output/"metadata.json").write_text(json.dumps(meta,indent=2),encoding="utf-8")
    with raw.open("x",encoding="utf-8") as f:
        for r in retry:
            if ledger.exists():
                with closing(sqlite3.connect(ledger)) as db:
                    if db.execute("SELECT count(*) FROM details WHERE http IN (401,403,429)").fetchone()[0]:
                        print("Quota/auth stop; remaining trials not attempted",flush=True)
                        break
            tr=run_isolated_trial(r["configuration"],tasks[r["task_id"]],r["repetition"],cfg["model"],
                cfg["temperature"],r["seed"],cfg["timeout_seconds"],False,r["trial_uid"])
            f.write(json.dumps(dataclasses.asdict(tr),default=str)+"\n")
            f.flush()
            os.fsync(f.fileno())
            print(tr.trial_uid,tr.status,flush=True)
            if any(x in (tr.error_message or "") for x in ["Free retry request/token limit","Verified Stockify","Provider quota/auth stop"]):
                break
    assert source_hashes=={p.name:digest(p) for p in [original/"raw_traces.jsonl",original/"requests.sqlite",original/"metadata.json"]}
    rescore_traces(str(raw),cfg["dataset_path"],str(output/"scored"))

if __name__=="__main__": main()
