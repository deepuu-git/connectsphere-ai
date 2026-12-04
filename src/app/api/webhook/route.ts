import { and, eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { gunzipSync } from "zlib";
import {
    CallSessionEndedEvent,
    CallSessionParticipantLeftEvent,
    CallSessionStartedEvent,
} from "@stream-io/node-sdk";

import { db } from "@/db";
import { agents, meetings } from "@/db/schema";
import { streamVideo } from "@/lib/stream-video";

export async function POST(req: NextRequest) {
    const signature = req.headers.get("x-signature");
    const apiKey = req.headers.get("x-api-key");

    if (!signature || !apiKey) {
        return NextResponse.json({ error: "Missing signature or API key" }, { status: 400 });
    }

    // Stream webhooks may arrive gzip compressed
    const raw = Buffer.from(await req.arrayBuffer());
    const isGzip = raw[0] === 0x1f && raw[1] === 0x8b;
    const body = (isGzip ? gunzipSync(raw) : raw).toString("utf8");

    if (!streamVideo.verifyWebhook(body, signature)) {
        return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
    }

    const payload = JSON.parse(body);
    console.log("WEBHOOK:", payload.type);

    if (payload.type === "call.closed_caption") {
        console.log(
            "CAPTION:",
            payload.closed_caption.speaker_id,
            "->",
            payload.closed_caption.text
        );
    }

    if (payload.type === "call.session_started") {
        const event = payload as CallSessionStartedEvent;
        const meetingId = event.call.custom?.meetingId;

        if (!meetingId) {
            return NextResponse.json({ error: "Missing meetingId" }, { status: 400 });
        }

        const [existingMeeting] = await db
            .select()
            .from(meetings)
            .where(and(eq(meetings.id, meetingId), eq(meetings.status, "upcoming")));

        if (!existingMeeting) {
            return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
        }

        const [existingAgent] = await db
            .select()
            .from(agents)
            .where(eq(agents.id, existingMeeting.agentId));

        if (!existingAgent) {
            return NextResponse.json({ error: "Agent not found" }, { status: 404 });
        }

        await db
            .update(meetings)
            .set({ status: "active", startedAt: new Date() })
            .where(eq(meetings.id, meetingId));

        const call = streamVideo.video.call("default", meetingId);
        await call.update({
            custom: { ...event.call.custom, agentInstructions: existingAgent.instructions },
        });

        const res = await fetch(
            `${process.env.AGENT_SERVER_URL}/calls/${meetingId}/sessions`,
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ call_type: "default" }),
            }
        );
        console.log("Agent server response:", res.status, await res.text());
    } else if (payload.type === "call.session_ended") {
        const event = payload as CallSessionEndedEvent;
        const meetingId = event.call.custom?.meetingId;

        if (meetingId) {
            await db
                .update(meetings)
                .set({ status: "processing", endedAt: new Date() })
                .where(and(eq(meetings.id, meetingId), eq(meetings.status, "active")));
        }
    } else if (payload.type === "call.session_participant_left") {
        const event = payload as CallSessionParticipantLeftEvent;
        const meetingId = event.call_cid.split(":")[1];

        if (meetingId) {
            await streamVideo.video.call("default", meetingId).end();
        }
    }

    return NextResponse.json({ status: "ok" });
}