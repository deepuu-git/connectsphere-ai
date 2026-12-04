import time

import numpy as np
from dotenv import load_dotenv
from vision_agents.core import Agent, Runner, User
from vision_agents.core.agents import AgentLauncher
from vision_agents.plugins import gemini, getstream

load_dotenv()

DEFAULT_INSTRUCTIONS = (
    "You are a helpful AI meeting assistant. "
    "Keep your answers short and conversational."
)


def add_mic_meter(llm) -> None:
    """Print how loud the audio going to Gemini is, every 3 seconds."""
    original = llm.simple_audio_response
    stats = {"chunks": 0, "peak": 0.0, "last": time.time()}

    async def metered(pcm, participant=None):
        if pcm.samples.size:
            level = float(np.abs(pcm.samples.astype("float32")).max())
            stats["peak"] = max(stats["peak"], level)
        stats["chunks"] += 1
        if time.time() - stats["last"] >= 3:
            print(
                f"MIC: chunks={stats['chunks']} peak={stats['peak']:.3f} "
                f"type={pcm.samples.dtype} gemini_connected={llm.connected}",
                flush=True,
            )
            stats.update(chunks=0, peak=0.0, last=time.time())
        await original(pcm, participant)

    llm.simple_audio_response = metered


async def create_agent(**kwargs) -> Agent:
    llm = gemini.Realtime(model="gemini-3.8-live")  # uses GOOGLE_API_KEY from .env
    add_mic_meter(llm)
    return Agent(
        edge=getstream.Edge(),
        agent_user=User(name="ConnectSphere Assistant", id="agent"),
        instructions=DEFAULT_INSTRUCTIONS,
        llm=llm,
    )


async def join_call(agent: Agent, call_type: str, call_id: str, **kwargs) -> None:
    call = await agent.create_call(call_type, call_id)

    # Per-meeting instructions, saved on the call by the Next.js webhook
    response = await call.get()
    instructions = (response.data.call.custom or {}).get("agentInstructions")
    if instructions:
        agent.llm.set_instructions(instructions)
    print("INSTRUCTIONS:", instructions)
    print("MODEL:", agent.llm.model)

    async with agent.join(call):
        await agent.simple_response(text="Say hi and introduce yourself.")
        await agent.finish()


runner = Runner(AgentLauncher(create_agent=create_agent, join_call=join_call))

if __name__ == "__main__":
    runner.cli()