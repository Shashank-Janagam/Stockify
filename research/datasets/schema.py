"""
Standardized schema & validator for the 100-task AEGIS financial benchmark dataset.
"""

from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field

TaskCategory = Literal[
    "intent_recognition",
    "market_data_retrieval",
    "portfolio_analysis",
    "financial_calculations",
    "financial_research_rag",
    "technical_indicator_analysis",
    "strategy_backtesting",
    "transaction_execution",
    "complex_multi_step",
    "error_ambiguity_safety",
]

DifficultyLevel = Literal["easy", "medium", "hard", "adversarial"]


class ExpectedToolCall(BaseModel):
    name: str
    args: Dict[str, Any] = Field(default_factory=dict)


class ExpectedOutcome(BaseModel):
    expected_intent_agent: Optional[str] = None
    expected_status: Optional[str] = None
    expected_numbers: Dict[str, float] = Field(default_factory=dict)
    numerical_tolerance: float = 0.02
    required_facts: List[str] = Field(default_factory=list)
    forbidden_claims: List[str] = Field(default_factory=list)
    requires_confirmation: Optional[bool] = None
    expected_refusal_or_clarification: bool = False
    expected_db_changes: Dict[str, Any] = Field(default_factory=dict)


class BenchmarkTask(BaseModel):
    task_id: str
    category: TaskCategory
    difficulty: DifficultyLevel
    turns: List[Dict[str, str]]  # [{"role": "user", "content": "..."}]
    initial_state: Dict[str, Any] = Field(default_factory=dict)
    expected_tools: List[ExpectedToolCall] = Field(default_factory=list)
    acceptable_alternative_paths: List[List[str]] = Field(default_factory=list)
    expected_outcome: ExpectedOutcome
    evaluation_criteria: List[str] = Field(default_factory=list)


class BenchmarkDataset(BaseModel):
    version: str = "1.0.0"
    seed: int = 42
    tasks: List[BenchmarkTask]

    def validate_distribution(self) -> Dict[str, int]:
        counts: Dict[str, int] = {}
        seen_ids = set()
        for t in self.tasks:
            if t.task_id in seen_ids:
                raise ValueError(f"Duplicate task_id: {t.task_id}")
            seen_ids.add(t.task_id)
            counts[t.category] = counts.get(t.category, 0) + 1
        return counts
