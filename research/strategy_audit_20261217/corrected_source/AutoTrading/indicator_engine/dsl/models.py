from typing import List, Dict, Any, Union, Literal
from pydantic import BaseModel, Field, model_validator, ConfigDict
import math

class StrictRule(BaseModel):
    model_config = ConfigDict(extra="forbid")

class IndicatorRef(StrictRule):
    indicator: str
    params: Dict[str, Any] = Field(default_factory=dict)
    @model_validator(mode="after")
    def validate_indicator(self):
        from ..registry import registry
        registry.validate(self.indicator, self.params)
        return self

class ComparisonCondition(IndicatorRef):
    indicator: str
    params: Dict[str, Any] = Field(default_factory=dict)
    comparison: Literal['>', '<', '>=', '<=', '==', '!=', 'crosses_above', 'crosses_below']
    value: Union[float, int, IndicatorRef]
    @model_validator(mode="after")
    def finite_value(self):
        if isinstance(self.value, (int, float)) and not math.isfinite(self.value):
            raise ValueError("Comparison value must be finite")
        return self

class LogicalCondition(StrictRule):
    operator: Literal['AND', 'OR']
    conditions: List[Union['ComparisonCondition', 'LogicalCondition']] = Field(min_length=1)

# This allows for nested recursive definitions
LogicalCondition.model_rebuild()

ConditionNode = Union[ComparisonCondition, LogicalCondition]
Strategy = ConditionNode
