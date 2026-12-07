import { gunzipSync } from "zlib";
import { and, eq, not } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";

import {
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
        

    }

    return NextResponse.json({ status: "ok" });
}