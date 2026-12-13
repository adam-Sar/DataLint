"""LangGraph state machine for DataLint's Gemini data reliability agent."""

from __future__ import annotations

import json
import logging
from typing import Annotated, Any, TypedDict

from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, AnyMessage, HumanMessage, SystemMessage
from langgraph.errors import GraphRecursionError
from langgraph.graph import END, START, StateGraph
from langgraph.graph.message import add_messages
from langgraph.prebuilt import ToolNode

from app.agent.tools import AgentRunAccumulator

logger = logging.getLogger(__name__)

_SYSTEM_PROMPT = """You are DataLint's senior data reliability agent.

Rules:
1. You inspect real dataset schemas, profiles, samples, SQL query results, and findings via your tools before claiming facts. Do NOT stop at existing deterministic findings—freely investigate the dataset for latent issues using `run_sql_query`, `sample_dataset_rows`, `inspect_value_distribution`, `column_quantiles`, and `cross_column_check`.
2. Record newly discovered problems (even subtle/low-frequency ones not flagged by hardcoded thresholds: cross-column contradictions, negative/impossible numbers, date-order bugs, whitespace/casing inconsistencies, sentinel strings, invalid formats, structural anomalies) using `propose_custom_finding` with either `sql_query` or `filters`.
3. Never guess numeric outlier bounds or recommend grouping unique identifier / reference lookup columns (like currency codes, country codes, IDs, or names) into "Other". Check `inspect_value_distribution(..., rare_first=True)` first.
4. Prefer concrete automated fixes over `review`. You may propose multiple distinct fixes for the same column. Use `propose_recommendation` with any typed operation OR a custom Polars SQL transformation (`sql_transform`):
   - `sql_transform`: `{sql: "SELECT ... FROM dataset ..."}` (full Polars SQL SELECT/WITH query reading `dataset` and returning the transformed table—also supports renaming placeholder `unnamed_col_*` or unclear column headers via `AS new_name`). ALWAYS prepare 1-3 `validation_checks` (`[{name, sql, expect}]` where `sql` queries the transformed output table `FROM dataset`, e.g. `SELECT COUNT(*) AS cnt FROM dataset WHERE ...`, and `expect` is `"zero_violations"`, `"zero_rows"`, or `"non_empty"`) plus `expected_columns` / `expected_row_change` (`"preserve"|"reduce"|"expand"`) so validation is pre-generated automatically.
   - `drop_duplicates`: `{subset_columns?: string[], keep?: "first"|"last"}`
   - `drop_column`: `{column}`
   - `impute_missing`: `{column, strategy: "mean"|"median"|"mode"|"constant", fill_value?}`
   - `cap_outliers`: `{column, lower?, upper?}` (check `column_quantiles` first!)
   - `replace_values`: `{column, mapping: {old: new}, case_sensitive?: bool}`
   - `normalize_text`: `{column, trim?: bool, case?: "none"|"lower"|"upper"|"title", collapse_whitespace?: bool}`
   - `cast_type`: `{column, target_type: "integer"|"float"|"boolean"|"date"|"datetime"|"string", strict?: bool}`
   - `group_rare_categorical`: `{column, min_count: int, keep_values?: string[], bucket_label?: string}`
   - `filter_rows`: `{filters: [{column, op, value}], action: "keep"|"remove"}`
   - `fill_conditional`: `{column, filters: [{column, op, value}], new_value}`
   - `review`: `{column?, reason}` (use only when domain judgment is strictly required)
   Valid filter ops: `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `in`, `is_null`, `is_not_null`, `contains`, `regex_match`, `regex_not_match`.
5. Ground `confidence` (0.1-0.99) in observed evidence (affected rate, rule clarity, and validation status).
6. Never claim a change has been applied until the user confirms. To let the user apply a fix from chat, call `request_apply_action(recommendation_id)` so they get an explicit confirmation button.
7. If `focus_recommendation` is present in `Active workspace context`, use it directly to explain and validate that recommendation (via `validate_recommendation`, `sample_dataset_rows`, or `run_sql_query`) — do NOT claim it does not exist if it is in `focus_recommendation`, and do NOT call `run_analysis_stage` when a profile already exists.
8. Keep answers concise, concrete, and grounded in exact numbers from tool outputs."""


class AgentGraphState(TypedDict):
    messages: Annotated[list[AnyMessage], add_messages]


def build_gemini_chat_model(*, api_key: str, model_name: str) -> BaseChatModel:
    """Construct the LangChain Gemini chat model with bounded timeout and retries."""

    from langchain_google_genai import ChatGoogleGenerativeAI

    return ChatGoogleGenerativeAI(
        model=model_name,
        google_api_key=api_key,
        timeout=300,
        max_retries=2,
    )


def _extract_text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict) and item.get("type") == "text":
                parts.append(str(item.get("text", "")))
        return "\n".join(parts).strip()
    return str(content)


def build_agent_graph(
    *,
    chat_model: BaseChatModel,
    tools: list[Any],
    system_prompt: str,
) -> Any:
    """Compile a LangGraph agent loop with bound inspection and dry-run tools."""

    bound_model = chat_model.bind_tools(tools) if tools else chat_model
    tool_node = ToolNode(tools)

    def call_model(state: AgentGraphState) -> dict[str, list[AnyMessage]]:
        msgs = [SystemMessage(content=system_prompt), *state["messages"]]
        response = bound_model.invoke(msgs)
        return {"messages": [response]}

    def route_after_model(state: AgentGraphState) -> str:
        last = state["messages"][-1]
        if isinstance(last, AIMessage) and getattr(last, "tool_calls", None):
            return "tools"
        return END

    graph = StateGraph(AgentGraphState)
    graph.add_node("agent", call_model)
    graph.add_node("tools", tool_node)
    graph.add_edge(START, "agent")
    graph.add_conditional_edges("agent", route_after_model, {"tools": "tools", END: END})
    graph.add_edge("tools", "agent")
    return graph.compile()


def run_agent_chat_turn(
    *,
    chat_model: BaseChatModel | None,
    tools: list[Any],
    context_summary: dict[str, Any],
    history_messages: list[dict[str, str]],
    user_content: str,
    max_tool_steps: int,
    acc: AgentRunAccumulator,
) -> str:
    """Run one conversational LangGraph turn and return the final assistant reply."""

    if chat_model is None:
        return _offline_reply(context_summary=context_summary, user_content=user_content)

    context_json = json.dumps(context_summary, default=str)[:36000]
    system_prompt = f"{_SYSTEM_PROMPT}\n\nActive workspace context:\n{context_json}"

    lc_messages: list[AnyMessage] = []
    for item in history_messages[-20:]:
        if item["role"] == "user":
            lc_messages.append(HumanMessage(content=item["content"]))
        elif item["role"] == "assistant":
            lc_messages.append(AIMessage(content=item["content"]))
    lc_messages.append(HumanMessage(content=user_content))

    compiled = build_agent_graph(
        chat_model=chat_model,
        tools=tools,
        system_prompt=system_prompt,
    )
    try:
        final_state = compiled.invoke(
            {"messages": lc_messages},
            config={"recursion_limit": max(4, max_tool_steps * 2 + 2)},
        )
    except GraphRecursionError:
        if acc.proposed_recommendation_ids:
            return (
                f"Completed analysis and persisted {len(acc.proposed_recommendation_ids)} "
                "validated recommendation(s)."
            )
        if acc.tool_events:
            return "Completed inspection steps: " + "; ".join(
                e["summary"] for e in acc.tool_events[-4:]
            )
        raise
    for msg in reversed(final_state["messages"]):
        if isinstance(msg, AIMessage) and not getattr(msg, "tool_calls", None):
            text = _extract_text(msg.content)
            if text:
                return text
    if acc.tool_events:
        return "Completed tool checks: " + "; ".join(e["summary"] for e in acc.tool_events[-3:])
    return "No response generated."


def _offline_reply(*, context_summary: dict[str, Any], user_content: str) -> str:
    """Deterministic fallback reply when Gemini API credentials are not configured."""

    focus = context_summary.get("focus_recommendation")
    dataset = context_summary.get("dataset")
    version = context_summary.get("active_version")
    findings = context_summary.get("findings") or []

    lines: list[str] = [
        "Gemini agent is in offline mode (`GEMINI_API_KEY` is not configured). "
        "Add `GEMINI_API_KEY=...` (or `LLM_API_KEY=...`) and `LLM_PROVIDER=gemini` in `.env` "
        "to enable interactive LangGraph analysis."
    ]
    if dataset:
        ver_str = f" (v{version['version_number']}, {version['row_count']} rows)" if version else ""
        lines.append(
            f"Current context: **{dataset['name']}**{ver_str} with {len(findings)} finding(s)."
        )
    if focus:
        val = focus.get("latest_validation") or {}
        val_summary = (val.get("impact") or {}).get("summary")
        lines.append(
            f"Focused recommendation: **{focus['title']}** (`{focus.get('operation_kind')}`). "
            + (f"Validated preview: {val_summary}" if val_summary else "")
        )
    return "\n\n".join(lines)
