import { NextRequest, NextResponse } from "next/server";

interface TranscriptRequest {
  videoIds: string[];
}

interface TranscriptResult {
  videoId: string;
  transcript: string;
  error?: string;
}

async function fetchSingleTranscript(
  videoId: string
): Promise<TranscriptResult> {
  try {
    console.log(`[Transcript API] Fetching transcript for ${videoId}...`);

    // Step 1: Fetch the YouTube video page
    const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const response = await fetch(videoUrl, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept-Language": "en-US,en;q=0.9",
      },
    });

    if (!response.ok) {
      console.log(
        `[Transcript API] Failed to fetch video page: ${response.status}`
      );
      return { videoId, transcript: "", error: `HTTP ${response.status}` };
    }

    const html = await response.text();

    // Step 2: Extract ytInitialPlayerResponse JSON
    const playerMatch = html.match(
      /var ytInitialPlayerResponse\s*=\s*(\{.+?\});(?:var|<\/script>)/s
    );

    if (!playerMatch) {
      console.log(`[Transcript API] No player response for ${videoId}`);
      return { videoId, transcript: "", error: "No player response" };
    }

    let playerData;
    try {
      playerData = JSON.parse(playerMatch[1]);
    } catch {
      console.log(
        `[Transcript API] Failed to parse player response for ${videoId}`
      );
      return { videoId, transcript: "", error: "Parse error" };
    }

    // Step 3: Get caption tracks
    const captionTracks =
      playerData?.captions?.playerCaptionsTracklistRenderer?.captionTracks;

    if (!captionTracks || captionTracks.length === 0) {
      console.log(`[Transcript API] No captions for ${videoId}`);
      return { videoId, transcript: "", error: "No captions" };
    }

    // Step 4: Find English track (prefer manual over auto-generated)
    const track =
      captionTracks.find(
        (t: { languageCode?: string; kind?: string }) =>
          t.languageCode?.startsWith("en") && t.kind !== "asr"
      ) ||
      captionTracks.find((t: { languageCode?: string }) =>
        t.languageCode?.startsWith("en")
      ) ||
      captionTracks[0];

    if (!track?.baseUrl) {
      console.log(`[Transcript API] No baseUrl for ${videoId}`);
      return { videoId, transcript: "", error: "No caption URL" };
    }

    console.log(
      `[Transcript API] Found caption track for ${videoId}, fetching...`
    );

    // Step 5: Fetch the transcript (use baseUrl as-is, don't modify)
    const transcriptRes = await fetch(track.baseUrl);

    if (!transcriptRes.ok) {
      console.log(
        `[Transcript API] Transcript fetch failed: ${transcriptRes.status}`
      );
      return {
        videoId,
        transcript: "",
        error: `Caption fetch ${transcriptRes.status}`,
      };
    }

    const transcriptText = await transcriptRes.text();

    // Step 6: Parse XML transcript
    if (transcriptText.includes("<text")) {
      const textMatches = transcriptText.match(/<text[^>]*>([^<]*)<\/text>/g);
      if (textMatches && textMatches.length > 0) {
        const texts = textMatches.map((m) =>
          m
            .replace(/<[^>]+>/g, "")
            .replace(/&amp;/g, "&")
            .replace(/&#39;/g, "'")
            .replace(/&quot;/g, '"')
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&#(\d+);/g, (_, code) =>
              String.fromCharCode(parseInt(code))
            )
            .replace(/\n/g, " ")
        );
        const fullTranscript = texts.join(" ").trim();
        const transcript = fullTranscript.slice(0, 1000);
        console.log(
          `[Transcript API] Got ${transcript.length} chars for ${videoId}`
        );
        return { videoId, transcript };
      }
    }

    // Try JSON format as fallback
    try {
      const json3 = JSON.parse(transcriptText);
      const texts: string[] = [];
      if (json3.events) {
        for (const event of json3.events) {
          if (event.segs) {
            const text = event.segs
              .map((s: { utf8?: string }) => s.utf8 || "")
              .join("")
              .trim();
            if (text) texts.push(text);
          }
        }
      }
      const fullTranscript = texts.join(" ");
      const transcript = fullTranscript.slice(0, 1000);
      console.log(
        `[Transcript API] Got ${transcript.length} chars (JSON) for ${videoId}`
      );
      return { videoId, transcript };
    } catch {
      console.log(`[Transcript API] Failed to parse transcript for ${videoId}`);
      return { videoId, transcript: "", error: "Parse failed" };
    }
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : "Unknown error";
    console.error(`[Transcript API] Error for ${videoId}:`, errorMessage);
    return { videoId, transcript: "", error: errorMessage };
  }
}

export async function POST(request: NextRequest) {
  try {
    const body: TranscriptRequest = await request.json();
    const { videoIds } = body;

    if (!videoIds || !Array.isArray(videoIds) || videoIds.length === 0) {
      return NextResponse.json(
        { error: "videoIds array is required" },
        { status: 400 }
      );
    }

    // Limit to 20 videos max
    const limitedIds = videoIds.slice(0, 20);

    console.log(
      `[Transcript API] Fetching transcripts for ${limitedIds.length} videos`
    );

    // Fetch all transcripts in parallel
    const results = await Promise.all(
      limitedIds.map((id) => fetchSingleTranscript(id))
    );

    // Convert to Record<videoId, transcript>
    const transcripts: Record<string, string> = {};
    for (const result of results) {
      transcripts[result.videoId] = result.transcript;
    }

    const successCount = Object.values(transcripts).filter((t) => t).length;
    console.log(
      `[Transcript API] Successfully fetched ${successCount}/${limitedIds.length} transcripts`
    );

    return NextResponse.json({ transcripts });
  } catch (error) {
    console.error("[Transcript API] Error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

// Health check
export async function GET() {
  return NextResponse.json({ status: "ok", service: "transcript-api" });
}
