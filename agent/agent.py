from dotenv import load_dotenv
from vision_agents.core import Agent, Runner, User
from vision_agents.core.agents import AgentLauncher
from vision_agents.plugins import gemini, getstream

load_dotenv()

DEFAULT_INSTRUCTIONS = (
    "You are a helpful AI meeting assistant. "
    "Keep your answers short and conversational."
)


async def create_agent(**kwargs) -> Agent:
    return Agent(
        edge=getstream.Edge(),
        agent_user=User(name="ConnectSphere Assistant", id="agent"),
        instructions=DEFAULT_INSTRUCTIONS,
        llm=gemini.Realtime(),  # uses GOOGLE_API_KEY from .env
    )


async def join_call(agent: Agent, call_type: str, call_id: str, **kwargs) -> None:
    call = await agent.create_call(call_type, call_id)

    # Per-meeting instructions, saved on the call by the Next.js webhook
    response = await call.get()
    instructions = (response.data.call.custom or {}).get("agentInstructions")
    if instructions:
        agent.llm.set_instructions(instructions)
    print ("INSTRUCTIONS:", instructions)    

    async with agent.join(call):
        await agent.simple_response(text="Say hi and introduce yourself.")
        await agent.finish()


runner = Runner(AgentLauncher(create_agent=create_agent, join_call=join_call))

if __name__ == "__main__":
    runner.cli()