# Adaptive AEGIS: Validating AI-Assisted Trading Strategies from Specification to Paper Execution

## Abstract

AI-assisted financial applications translate natural-language requests into executable
strategies, but syntactically valid rules can conceal changes in trading semantics.
This paper presents Adaptive AEGIS, an architecture that separates model-assisted strategy
specification from deterministic validation, backtesting and paper-execution decisions.
The system combines adaptive request routing, an editable strategy representation, explicit
risk units and temporal crossover operators. We evaluate its configuration and execution
boundaries using 40 frozen cases spanning indicators, crossovers, multiple indicators,
risk controls, nested logic and ambiguous inputs. An independently implemented reference
defines expected signals and position transitions on a seeded synthetic market series.
An initial audit identifies silent rule substitution, unsupported crossover semantics,
inconsistent stop-loss units and omitted strategy exits in the paper decision loop.
Following corrections, validation-contract agreement increases from 33/40 to 40/40,
exact signal-vector agreement from 8/32 to 32/32, and paper-decision agreement from
4/32 to 32/32. The four initial paper matches require no trades. These results establish
regression conformance on the examined cases. They do not measure natural-language
generation accuracy, live-feed performance, user experience or investment profitability.
We provide a failure taxonomy, frozen expectations, raw traces and source hashes to support
transparent evaluation of AI-assisted strategy systems.

## Keywords

Agentic AI, financial decision support, strategy validation, semantic consistency,
paper trading, reproducible evaluation
