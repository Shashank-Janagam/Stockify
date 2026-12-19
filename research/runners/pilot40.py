import os,sys,json
from pathlib import Path
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
if __name__=="__main__":
    if "--authorize-paid-run" not in sys.argv: raise SystemExit("authorization required")
    from runners.run_benchmark import run_experiment
    cfg=json.loads((root/"configs/adaptive_live_40.json").read_text())
    assert cfg["output_dir"]=="results/adaptive_live_40" and cfg["model"]=="gemini-3.5-flash-lite"
    os.environ["PAPERBULL_GUARD40"]="1"
    os.environ["AEGIS_LLM_PROVIDER"]="gemini"
    os.environ["AEGIS_MODEL"]=cfg["model"]
    run_experiment(cfg,resume=True,authorize_paid_run=True)
