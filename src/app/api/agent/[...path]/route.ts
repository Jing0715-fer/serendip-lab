import { NextRequest, NextResponse } from 'next/server';

const AGENT_PORT = process.env.AGENT_PORT || '3002';
const AGENT_SERVICE_URL = process.env.AGENT_SERVICE_URL || `http://localhost:${AGENT_PORT}`;

export const dynamic = 'force-dynamic';

function forwardHeaders(request: NextRequest): Record<string, string> {
  const out: Record<string, string> = {};
  request.headers.forEach((v, k) => {
    const lk = k.toLowerCase();
    if (lk === 'host' || lk === 'connection' || lk === 'content-length') return;
    out[k] = v;
  });
  return out;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  const { path } = await params;
  const url = new URL(request.url);
  const search = url.search;

  const target = `${AGENT_SERVICE_URL}/api/agent/${path.join('/')}${search}`;
  let res: Response;
  try {
    res = await fetch(target, {
      headers: forwardHeaders(request),
      signal: request.signal,
      cache: 'no-store',
    });
  } catch (err) {
    return NextResponse.json(
      { error: `无法连接 agent-service（端口 ${AGENT_PORT}）：${err instanceof Error ? err.message : String(err)}` },
      { status: 502 }
    );
  }

  const contentType = res.headers.get('Content-Type') ?? 'application/json';
  const isSse = contentType.includes('text/event-stream') || path[path.length - 1] === 'stream';
  if (isSse && res.body) {
    return new Response(res.body, {
      status: res.status,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    });
  }

  const body = await res.text();
  return new NextResponse(body, {
    status: res.status,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
    },
  });
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  const { path } = await params;
  const url = new URL(request.url);
  const search = url.search;

  const target = `${AGENT_SERVICE_URL}/api/agent/${path.join('/')}${search}`;
  const body = await request.text();

  const res = await fetch(target, {
    method: 'POST',
    headers: {
      'Content-Type': request.headers.get('Content-Type') ?? 'application/json',
    },
    body,
  });

  const resBody = await res.text();
  return new NextResponse(resBody, {
    status: res.status,
    headers: {
      'Content-Type': res.headers.get('Content-Type') ?? 'application/json',
    },
  });
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  const { path } = await params;
  const url = new URL(request.url);
  const search = url.search;

  const target = `${AGENT_SERVICE_URL}/api/agent/${path.join('/')}${search}`;
  const body = await request.text();

  const res = await fetch(target, {
    method: 'PATCH',
    headers: {
      'Content-Type': request.headers.get('Content-Type') ?? 'application/json',
    },
    body,
  });

  const resBody = await res.text();
  return new NextResponse(resBody, {
    status: res.status,
    headers: {
      'Content-Type': res.headers.get('Content-Type') ?? 'application/json',
    },
  });
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  const { path } = await params;
  const url = new URL(request.url);
  const search = url.search;

  const target = `${AGENT_SERVICE_URL}/api/agent/${path.join('/')}${search}`;
  const res = await fetch(target, {
    method: 'DELETE',
    headers: Object.fromEntries(request.headers.entries()),
  });

  const resBody = await res.text();
  return new NextResponse(resBody, {
    status: res.status,
    headers: {
      'Content-Type': res.headers.get('Content-Type') ?? 'application/json',
    },
  });
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  const { path } = await params;
  const url = new URL(request.url);
  const search = url.search;

  const target = `${AGENT_SERVICE_URL}/api/agent/${path.join('/')}${search}`;
  const body = await request.text();

  const res = await fetch(target, {
    method: 'PUT',
    headers: {
      'Content-Type': request.headers.get('Content-Type') ?? 'application/json',
    },
    body,
  });

  const resBody = await res.text();
  return new NextResponse(resBody, {
    status: res.status,
    headers: {
      'Content-Type': res.headers.get('Content-Type') ?? 'application/json',
    },
  });
}
