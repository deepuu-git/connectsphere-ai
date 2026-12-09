import { gunzipSync } from "zlib";
import { and, eq, not } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";

import {
    MessageNewEvent,
    CallSessionEndedEvent,
    CallTranscriptionReadyEvent,
    CallRecordingReadyEvent,
    CallSessionParticipantLeftEvent,
    CallSessionStartedEvent,
} from "@stream-io/node-sdk";

import { db } from "@/db";
import { agents, meetings } from "@/db/schema";
import { streamVideo } from "@/lib/stream-video";
import { inngest } from "@/inngest/client";
import { generateAvatarUri } from "@/lib/avatar";
import { streamChat } from "@/lib/stream-chat";

const GEMINI_MODEL = process.env.GEMINI_MODEL ?? "gemini-3.5-flash";

type ChatTurn = { role: "user" | "model"; text: string };

// Gemini replacement for openaiClient.chat.completions.create(...)
async function askGemini(system: string, history: ChatTurn[]): Promise<string> {
    // Gemini wants the roles to alternate, so merge messages with the same role
    const contents: { role: string; parts: { text: string }[] }[] = [];
    for (const turn of history) {
        const last = contents[contents.length - 1];
        if (last && last.role === turn.role) {
            last.parts[0].text += "\n" + turn.text;
        } else {
            contents.push({ role: turn.role, parts: [{ text: turn.text }] });
        }
    }
    // and the conversation has to start with the user
    while (contents.length && contents[0].role !== "user") contents.shift();
    if (contents.length === 0) return "";

    const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
        {
            method: "POST",
            signal: AbortSignal.timeout(60_000),
            headers: {
                "Content-Type": "application/json",
                "x-goog-api-key": process.env.GOOGLE_API_KEY!,
            },
            body: JSON.stringify({
                systemInstruction: { parts: [{ text: system }] },
                contents,
            }),
        }
    );
    if (!res.ok) throw new Error(`Gemini error ${res.status}: ${await res.text()}`);

    const data = await res.json();
    return (data.candidates?.[0]?.content?.parts ?? [])
        .map((p: { text?: string }) => p.text ?? "")
        .join("")
        .trim();
}

function verifySignatureWithSDK(body: string, signature: string): boolean {
    return streamVideo.verifyWebhook(body, signature);
};

export async function POST(req: NextRequest) {
    const signature = req.headers.get("x-signature");
    const apiKey = req.headers.get("x-api-key");


  if(!signature || !apiKey) {
    return NextResponse.json(
        { error: "Missing signature or API key" },
        { status: 400 }
    );
   }

   const raw = Buffer.from(await req.arrayBuffer());
const isGzip = raw[0] === 0x1f && raw[1] === 0x8b;
const body = (isGzip ? gunzipSync(raw) : raw).toString("utf8");

   if(!verifySignatureWithSDK(body, signature)) {
      return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
    }

    let payload: unknown;
    try {
        payload = JSON.parse(body) as Record<string, unknown>;
    } catch {
        return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

    const eventType = (payload as Record<string, unknown>)?.type;


    if (eventType === "call.session_started") {
        console.log("SESSION STARTED EVENT RECEIVED!");
        const event = payload as CallSessionStartedEvent;
        const meetingId = event.call.custom?.meetingId;

        if(!meetingId) {
            return NextResponse.json({ error: "Missing meetingId" }, { status: 400 });
        }

        const [existingMeeting] = await db
           .select()
           .from(meetings)
           .where(
                and(
                  eq(meetings.id, meetingId),
                  not(eq(meetings.status, "completed")),
                  not(eq(meetings.status, "active")),
                  not(eq(meetings.status, "cancelled")),
                  not(eq(meetings.status, "processing")),
                )
            );

        if(!existingMeeting) {
            return NextResponse.json({ error: "Missing not found "}, { status: 404 });
        } 
        
        await db
          .update(meetings)
          .set({
            status: "active",
            startedAt: new Date(),
        })
        .where(eq(meetings.id, existingMeeting.id));

        const [existingAgent] = await db
           .select()
           .from(agents)
           .where(eq(agents.id, existingMeeting.agentId));

        if(!existingAgent) {
            return NextResponse.json({ error: "Agent not found" }, { status: 404 });
        }  
        
        const call = streamVideo.video.call("default", meetingId);

        // Python agent reads these instructions from the call
        await call.update({
            custom: {
                ...event.call.custom,
                agentInstructions: existingAgent.instructions,
            },
        });

        // Ask the Python (Gemini) agent to join the call
        try {
            const response = await fetch(
                `${process.env.AGENT_SERVER_URL}/calls/${meetingId}/sessions`,
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ call_type: "default" }),
                }
            );
            console.log("Agent server response:", response.status);
        } catch (err) {
            console.error("Agent server not reachable:", err);
        }
    } else if (eventType === "call.session_participant_left") {
        const event = payload as CallSessionParticipantLeftEvent;
        const meetingId = event.call_cid.split(":")[1]; // call_cid if formatted as "type:id"

        if (!meetingId) {
            return NextResponse.json({ error: "Missing meetingId" }, { status: 400 });
        }

        const call = streamVideo.video.call("default", meetingId);
        await call.end();
    } else if (eventType === "call.session_ended") {
        const event = payload as CallSessionEndedEvent;
        const meetingId = event.call.custom?.meetingId;

        if (!meetingId) {
            return NextResponse.json({ error: "Missing meetingId" }, { status: 400 });
        }

        await db
         .update(meetings)
         .set({
            status: "processing",
            endedAt: new Date(),
        })
        .where(and(eq(meetings.id, meetingId), eq(meetings.status, "active")));
    } else if (eventType === "call.transcription_ready") {
        const event = payload as CallTranscriptionReadyEvent;
        const meetingId = event.call_cid.split(":")[1]; // call_cid if formatted as "type:id"

        const [updatedMeeting] = await db
          .update(meetings)
          .set({
            tranScriptUrl: event.call_transcription.url,
        })
         .where(eq(meetings.id, meetingId))
         .returning();

         if(!updatedMeeting) {
            return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
        }

        await inngest.send({
            name: "meetings/processing",
            data: { 
                meetingId: updatedMeeting.id,
                transcriptUrl: updatedMeeting.tranScriptUrl 
            },
        });
    } else if (eventType === "call.recording_ready") {
        const event = payload as CallRecordingReadyEvent;
        const meetingId = event.call_cid.split(":")[1]; // call_cid if formatted as "type:id"

        await db
          .update(meetings)
          .set({
            recordingUrl: event.call_recording.url,
        })
        .where(eq(meetings.id, meetingId));
    } else if (eventType === "message.new") {
        const event = payload as MessageNewEvent;

        const userId = event.user?.id;
        const channelId = event.channel_id;
        const text = event.message?.text;

        if (!userId || !channelId || !text)
        {
            return NextResponse.json(
               { error: "Missing required fields" },
              { status: 400 }
            );
        }

        const [existingMeeting] = await db
           .select()
           .from(meetings)
           .where(and(eq(meetings.id, channelId), eq(meetings.status, "completed")));

        if (!existingMeeting) {
            return NextResponse.json({ error: "Meeting not found "}, { status: 404 });
        }  
        
        const [existingAgent] = await db
           .select()
           .from(agents)
           .where(eq(agents.id, existingMeeting.agentId));

        if (!existingAgent) {
            return NextResponse.json({ error: "Agent not found" }, { status: 404 });
        }

        if (userId !== existingAgent.id) {
          const instructions = `
            You are an AI assistant helping the user revisit a recently completed meeting.
             Below is a summary of the meeting, generated from the transcript:
      
           ${existingMeeting.summary}
      
           The following are your original instructions from the live meeting assistant. Please continue to follow these behavioral guidelines as you assist the user:
      
           ${existingAgent.instructions}
      
           The user may ask questions about the meeting, request clarifications, or ask for follow-up actions.
           Always base your responses on the meeting summary above.
      
          You also have access to the recent conversation history between you and the user. Use the context of previous messages to provide relevant, coherent, and helpful responses. If the user's question refers to something discussed earlier, make sure to take that into account and maintain continuity in the conversation.
      
          If the summary does not contain enough information to answer a question, politely let the user know.
      
           Be concise, helpful, and focus on providing accurate information from the meeting and the ongoing conversation.
          `;

          const channel = streamChat.channel("messaging", channelId);
          await channel.watch();

          // last 5 messages of the chat, used as conversation history
          const history: ChatTurn[] = channel.state.messages
            .slice(-5)
            .filter((msg) => msg.text && msg.text.trim() !== "")
            .map((msg) => ({
                role: msg.user?.id === existingAgent.id ? ("model" as const) : ("user" as const),
                text: msg.text as string,
            }));

          // make sure the newest question is included
          const lastTurn = history[history.length - 1];
          if (!lastTurn || lastTurn.role !== "user" || lastTurn.text !== text) {
            history.push({ role: "user", text });
          }

          let replyText = "";
          try {
            replyText = await askGemini(instructions, history);
          } catch (err) {
            console.error("Gemini chat error:", err);
          }

          if (!replyText) {
            return NextResponse.json({ error: "No response from Gemini" }, { status: 500 });
          }

          const avatarUrl = generateAvatarUri({
            seed: existingAgent.name,
            variant: "botttsNeutral",
          });

          await streamChat.upsertUser({
            id: existingAgent.id,
            name: existingAgent.name,
            image: avatarUrl,
          });

          await channel.sendMessage({
            text: replyText,
            user: {
                id: existingAgent.id,
                name: existingAgent.name,
                image: avatarUrl,
            },
          });
        }
    }

    return NextResponse.json({ status: "ok" });
}