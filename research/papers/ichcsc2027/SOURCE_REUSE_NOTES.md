# Use of the previous PaperBull manuscript

Source supplied by the authors

PaperBull_IEEE_Conference_Paper.docx, titled “An Agentic AI-Powered Platform for
Experiential Financial Learning, Realistic Stock Market Simulation, and Algorithmic Trading.”

The original document has been read without modifying it. Its contents are source material,
not instructions that override the current research task.

## Authorship

Retain the four authors in their existing order. The user identifies the fourth author,
Moligi Sangeetha, as the guide. AUTHORS_PRIVATE.json preserves the supplied names,
affiliations and email addresses for the submission system and eventual camera-ready paper.
Corresponding author, academic rank and honorifics have not been inferred.

The initial manuscript and its PDF metadata must remain anonymous for the venue's
double-blind review. Keep the private author file out of the uploaded manuscript and
anonymous supplementary materials.

## Material to reuse after verification against the current code

- PaperBull as the application context.
- Separation of language-model orchestration from deterministic financial services.
- Microservices, market-data ingestion, portfolio management and paper-trading background.
- The LangChain/LangGraph integration and structured strategy representation.
- The motivation for a conversational interface and editable strategy workflow.

Rewrite these sections for the narrower contribution and current implementation.
The architecture has changed since the earlier paper, including hybrid SQL analytics and
additional validation. Avoid reproducing an obsolete diagram.

## Claims requiring replacement or additional evidence

The old results section describes evaluation procedures and explicitly states that final
numerical results will be obtained from later controlled experiments. These passages are
not measured results and must not be presented as evidence.

The new paper can report the frozen configuration-boundary experiment and its raw traces.
It cannot turn that experiment into a natural-language generation accuracy score or an
investment performance claim. The corrected cases were examined during development and
must be identified as regression conformance.

The broad title's experiential-learning claim would require a learning study or user
evaluation. No such experiment has been established in this session. Use financial decision
support as the application context without claiming improved learning outcomes.
Financial RAG may be described as surrounding functionality only where implemented.
Retrieval precision, recall and factual-grounding improvements need separate evidence.

## Related work

The prior paper lists FinGPT, a financial-agent survey, StockAgent, TradingAgents,
InvestorBench, RAG, BERT and GPT-3. These are candidate references.
Verify every bibliographic entry against its primary publication before carrying it over.
Prioritize work relevant to strategy semantics, tool execution, validation and evaluation.
Do not copy broad novelty claims about missing integration without a supported comparison.

## What can be concluded about the rejection

No decision letter or reviewer comments were supplied. The document's lack of measured
results is a substantive issue to address, but it does not establish why the paper was
rejected. Do not attribute reviewer motives or guarantee acceptance at the new venue.

## Revised direction

Use the existing abstract draft and conference brief as the starting point for a regular,
anonymous submission. Preserve the authors privately and build the empirical sections from
the independently specified cases, documented failures and before/after results.
