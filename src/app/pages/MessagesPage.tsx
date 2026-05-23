import { useEffect, useMemo, useState, useRef } from "react";
import { useLocation, useNavigate } from "react-router";
import { Send } from "lucide-react";
import Navbar from "../components/Navbar";

import { messagesAPI, proposalsAPI, userAPI } from "../services/api";

type UserDTO = {
  id: number;
  nombre: string;
  correo: string;
  programa?: string | null;
};

type BackendProposalDTO = {
  id: number;
  oferta: string;
  mensaje?: string | null;
  estado: string;
  fechaCreacion?: string;
  fechaDecision?: string | null;
  usuarioOrigen?: string | null;
  usuarioDestino?: string | null;
  publicacionId?: number;
  tituloPublicacion?: { titulo?: string } | null;
};

type MessageDTO = {
  id: number;
  contenido: string;
  fechaEnvio?: string;
  remitenteId: number;
  remitenteNombre?: string;
  destinatarioId: number;
  destinatarioNombre?: string;
  publicacionId: number;
};

type Conversation = {
  key: string;
  publicacionId: number;
  publicacionTitulo: string;
  other: {
    id: number | null;
    correo: string;
    nombre: string;
    initials: string;
  };
};

function getCurrentUserId(): number | null {
  const rawUser = localStorage.getItem("user");
  if (!rawUser) return null;
  try {
    const parsed = JSON.parse(rawUser);
    const rawId = parsed?.id ?? parsed?.idUsuario ?? parsed?.userId ?? parsed?.usuarioId ?? parsed?.usuario?.id;
    const id = Number(rawId);
    return Number.isFinite(id) ? id : null;
  } catch {
    return null;
  }
}

function initialsFromName(name: string) {
  const parts = (name || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0]?.[0] || "";
  const last = parts.length > 1 ? parts[parts.length - 1]?.[0] || "" : "";
  return (first + last).toUpperCase();
}

function mapEstado(estado?: string) {
  const normalized = (estado || "").trim().toUpperCase();
  if (normalized === "ACEPTADA") return "aceptada";
  if (normalized === "RECHAZADA") return "rechazada";
  return "pendiente";
}

export default function MessagesPage() {
  const navigate = useNavigate();
  const location = useLocation();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageDTO[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [newMessage, setNewMessage] = useState("");
  const [conversationsWithNewMessages, setConversationsWithNewMessages] = useState<Set<string>>(new Set());
  const [lastSeenMessageIds, setLastSeenMessageIds] = useState<Map<string, number>>(new Map());
  const [messageCountPerConversation, setMessageCountPerConversation] = useState<Map<string, number>>(new Map());
  const lastSeenMessageIdsRef = useRef<Map<string, number>>(new Map());
  const messageCountRef = useRef<Map<string, number>>(new Map());

  // Mantener las refs sincronizadas con el state
  useEffect(() => {
    lastSeenMessageIdsRef.current = lastSeenMessageIds;
  }, [lastSeenMessageIds]);

  useEffect(() => {
    messageCountRef.current = messageCountPerConversation;
  }, [messageCountPerConversation]);

  const currentUserId = useMemo(() => getCurrentUserId(), []);

  const query = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const preselectPublicacionId = useMemo(() => {
    const raw = query.get("publicacionId");
    const parsed = raw ? Number(raw) : NaN;
    return Number.isFinite(parsed) ? parsed : null;
  }, [query]);
  const preselectWith = useMemo(() => query.get("with"), [query]);

  const selectedConversation = useMemo(
    () => conversations.find((c) => c.key === selectedKey) || null,
    [conversations, selectedKey]
  );

  useEffect(() => {
    if (!localStorage.getItem("token") || currentUserId == null) {
      navigate("/login");
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError("");

    const loadConversations = () => {
      Promise.allSettled([userAPI.list(), proposalsAPI.getSent(), proposalsAPI.getReceived()])
        .then(([usersRes, sentRes, recvRes]) => {
          if (cancelled) return;

          const users: UserDTO[] =
            usersRes.status === "fulfilled" && Array.isArray(usersRes.value.data) ? usersRes.value.data : [];
          const byEmail = new Map<string, UserDTO>();
          users.forEach((u) => {
            if (u?.correo) byEmail.set(String(u.correo).toLowerCase(), u);
          });

          const sent: BackendProposalDTO[] =
            sentRes.status === "fulfilled" && Array.isArray(sentRes.value.data) ? sentRes.value.data : [];
          const received: BackendProposalDTO[] =
            recvRes.status === "fulfilled" && Array.isArray(recvRes.value.data) ? recvRes.value.data : [];

          const accepted = [...sent.map((p) => ({ p, tipo: "enviada" as const })), ...received.map((p) => ({ p, tipo: "recibida" as const }))]
            .filter(({ p }) => mapEstado(p.estado) === "aceptada")
            .filter(({ p }) => p.publicacionId != null);

          const convs: Conversation[] = [];
          const seen = new Set<string>();

          accepted.forEach(({ p, tipo }) => {
            const publicacionId = Number(p.publicacionId);
            if (!Number.isFinite(publicacionId)) return;

            const otherEmailRaw = tipo === "enviada" ? p.usuarioDestino : p.usuarioOrigen;
            const otherEmail = (otherEmailRaw || "").trim();
            if (!otherEmail) return;

            const otherUser = byEmail.get(otherEmail.toLowerCase());
            const otherName = otherUser?.nombre || otherEmail;
            const otherId = otherUser?.id ?? null;
            const key = `${publicacionId}:${otherEmail.toLowerCase()}`;
            if (seen.has(key)) return;
            seen.add(key);

            const titulo = p?.tituloPublicacion?.titulo || `Publicación #${publicacionId}`;

            convs.push({
              key,
              publicacionId,
              publicacionTitulo: titulo,
              other: {
                id: otherId,
                correo: otherEmail,
                nombre: otherName,
                initials: initialsFromName(otherName),
              },
            });
          });

          setConversations(convs);

          // Preselección desde query params (si aplica)
          if (preselectPublicacionId != null && preselectWith) {
            const targetKey = `${preselectPublicacionId}:${preselectWith.toLowerCase()}`;
            if (convs.some((c) => c.key === targetKey)) {
              setSelectedKey(targetKey);
              return;
            }
          }

          setSelectedKey(convs[0]?.key ?? null);
        })
        .catch((e: any) => {
          if (cancelled) return;
          setError(e?.message || "No se pudieron cargar las conversaciones");
          setConversations([]);
        })
        .finally(() => {
          if (cancelled) return;
          setLoading(false);
        });
    };

    loadConversations();

    // Polling cada 10 segundos para nuevas conversaciones aceptadas
    const interval = setInterval(loadConversations, 10000);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [currentUserId, navigate, preselectPublicacionId, preselectWith]);

  // Inicializar últimos IDs visto cuando se cargan las conversaciones
  useEffect(() => {
    if (!currentUserId || conversations.length === 0) return;

    let cancelled = false;

    const initializeLastIds = async () => {
      const newIds = new Map<string, number>();
      const newCounts = new Map<string, number>();

      for (const conv of conversations) {
        if (cancelled) return;
        if (!conv.other.id) continue;

        try {
          const res = await messagesAPI.getConversation({
            usuario1: currentUserId,
            usuario2: conv.other.id,
            publicacionId: conv.publicacionId,
          });

          const msgs = Array.isArray(res.data) ? res.data : [];
          newCounts.set(conv.key, msgs.length);
          
          if (msgs.length > 0) {
            const lastMessage = msgs[msgs.length - 1];
            if (lastMessage?.id) {
              newIds.set(conv.key, lastMessage.id);
            }
          }
        } catch {
          // Ignorar errores
        }
      }

      if (!cancelled) {
        setLastSeenMessageIds(newIds);
        setMessageCountPerConversation(newCounts);
      }
    };

    initializeLastIds();

    return () => {
      cancelled = true;
    };
  }, [conversations, currentUserId]);

  useEffect(() => {
    if (!selectedConversation || currentUserId == null) {
      setMessages([]);
      return;
    }

    if (selectedConversation.other.id == null) {
      setMessages([]);
      return;
    }

    let cancelled = false;
    setMessagesLoading(true);
    setError("");

    const loadMessages = () => {
      messagesAPI
        .getConversation({
          usuario1: currentUserId,
          usuario2: selectedConversation.other.id,
          publicacionId: selectedConversation.publicacionId,
        })
        .then((res) => {
          if (cancelled) return;
          const newMessages = Array.isArray(res.data) ? res.data : [];
          setMessages(newMessages);

          // Actualizar el último ID visto y count para esta conversación
          if (newMessages.length > 0) {
            const lastMessage = newMessages[newMessages.length - 1];
            if (lastMessage?.id) {
              setLastSeenMessageIds((prev) => new Map(prev).set(selectedConversation.key, lastMessage.id));
            }
            setMessageCountPerConversation((prev) => new Map(prev).set(selectedConversation.key, newMessages.length));
          }

          // Limpiar indicador de nuevo cuando se abre la conversación
          setConversationsWithNewMessages((prev) => {
            const updated = new Set(prev);
            updated.delete(selectedConversation.key);
            return updated;
          });
        })
        .catch((err: any) => {
          if (cancelled) return;
          setMessages([]);
          setError(err?.response?.data?.message || "No se pudieron cargar los mensajes");
        })
        .finally(() => {
          if (cancelled) return;
          setMessagesLoading(false);
        });
    };

    loadMessages();

    // Polling cada 3 segundos para nuevos mensajes en tiempo real
    const interval = setInterval(loadMessages, 3000);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [currentUserId, selectedConversation?.key]);

  const sendMessage = async () => {
    if (!selectedConversation || currentUserId == null) return;
    if (selectedConversation.other.id == null) {
      alert("No se pudo identificar el usuario destinatario");
      return;
    }

    const contenido = newMessage.trim();
    if (!contenido) return;

    try {
      setSending(true);
      const res = await messagesAPI.send({
        remitenteId: currentUserId,
        destinatarioId: selectedConversation.other.id,
        publicacionId: selectedConversation.publicacionId,
        contenido,
      });

      setMessages((prev) => [...prev, res.data as MessageDTO]);
      setNewMessage("");
    } catch (err: any) {
      alert(err?.response?.data?.message || "No se pudo enviar el mensaje");
    } finally {
      setSending(false);
    }
  };

  // Limpiar indicador de mensaje nuevo cuando se selecciona la conversación
  useEffect(() => {
    if (selectedKey) {
      setConversationsWithNewMessages((prev) => {
        const updated = new Set(prev);
        updated.delete(selectedKey);
        return updated;
      });
    }
  }, [selectedKey]);

  // Verificar mensajes nuevos en conversaciones no seleccionadas
  useEffect(() => {
    if (!currentUserId || conversations.length === 0) return;

    let cancelled = false;

    const checkNewMessages = async () => {
      for (const conv of conversations) {
        if (cancelled) return;
        if (conv.key === selectedKey) continue; // Saltar la seleccionada
        if (!conv.other.id) continue;

        try {
          const res = await messagesAPI.getConversation({
            usuario1: currentUserId,
            usuario2: conv.other.id,
            publicacionId: conv.publicacionId,
          });

          if (cancelled) return;

          const msgs = Array.isArray(res.data) ? res.data : [];
          const currentCount = messageCountRef.current.get(conv.key) || 0;
          const newCount = msgs.length;

          // Si el count de mensajes aumentó, hay mensaje nuevo
          if (newCount > currentCount) {
            setConversationsWithNewMessages((prev) => new Set([...prev, conv.key]));
            // Actualizar el count
            setMessageCountPerConversation((prev) => new Map(prev).set(conv.key, newCount));
          }
        } catch {
          // Ignorar errores
        }
      }
    };

    checkNewMessages();

    // Verificar cada 5 segundos
    const interval = setInterval(checkNewMessages, 5000);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [currentUserId, conversations, selectedKey]);

  return (
    <div className="min-h-screen bg-gray-50">
      <Navbar isAuthenticated />

      <main className="max-w-5xl mx-auto px-4 py-6">
        <h1 className="text-2xl text-gray-900 mb-4" style={{ fontWeight: 700 }}>Mensajes</h1>

        {loading && <p className="text-sm text-gray-500">Cargando conversaciones...</p>}
        {!loading && error && <p className="text-sm text-red-500 mb-3">{error}</p>}

        {!loading && (
        <div className="bg-white border border-gray-200 rounded-xl overflow-hidden flex" style={{ height: "calc(100vh - 180px)", minHeight: 400 }}>
          {/* Sidebar */}
          <div className="w-72 border-r border-gray-100 flex flex-col flex-shrink-0">
            <div className="p-3 border-b border-gray-100">
              <input
                type="text"
                placeholder="Conversaciones (solo aceptadas)"
                className="w-full px-3 py-2 border border-gray-200 rounded-md text-sm focus:outline-none focus:border-[#1B6B35]"
                disabled
              />
            </div>
            <div className="flex-1 overflow-y-auto">
              {conversations.length === 0 ? (
                <div className="p-4 text-sm text-gray-500">
                  No tienes conversaciones aún. Se habilitan cuando una propuesta queda <strong>aceptada</strong>.
                </div>
              ) : (
                conversations.map((conv) => {
                  const hasNewMessages = conversationsWithNewMessages.has(conv.key);
                  const isSelected = selectedKey === conv.key;
                  return (
                    <button
                      key={conv.key}
                      onClick={() => setSelectedKey(conv.key)}
                      className={`w-full flex items-center gap-3 p-3 hover:bg-gray-50 transition-all text-left border-b border-gray-50 ${
                        isSelected ? "bg-green-50" : hasNewMessages ? "bg-blue-200 border-l-4 border-l-blue-500" : ""
                      }`}
                    >
                      <div
                        className="w-10 h-10 rounded-full flex items-center justify-center text-white text-sm flex-shrink-0"
                        style={{ backgroundColor: "#1B6B35", fontWeight: 700 }}
                      >
                        {conv.other.initials}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex justify-between items-center mb-0.5">
                          <span 
                            className={`text-sm truncate ${hasNewMessages && !isSelected ? "text-blue-900" : "text-gray-900"}`} 
                            style={{ fontWeight: hasNewMessages && !isSelected ? 700 : 600 }}
                          >
                            {conv.other.nombre}
                          </span>
                          {hasNewMessages && !isSelected && (
                            <span className="bg-red-600 text-white text-xs rounded-full w-6 h-6 flex items-center justify-center flex-shrink-0 ml-2" style={{ fontWeight: 700 }}>
                              1
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-gray-500 truncate">{conv.publicacionTitulo}</p>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Chat area */}
          <div className="flex-1 flex flex-col">
            {/* Header */}
            <div className="flex items-center gap-3 p-4 border-b border-gray-100">
              {selectedConversation ? (
                <>
                  <div
                    className="w-9 h-9 rounded-full flex items-center justify-center text-white text-sm"
                    style={{ backgroundColor: "#1B6B35", fontWeight: 700 }}
                  >
                    {selectedConversation.other.initials}
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm text-gray-900 truncate" style={{ fontWeight: 600 }}>
                      {selectedConversation.other.nombre}
                    </p>
                    <p className="text-xs text-gray-500 truncate">{selectedConversation.publicacionTitulo}</p>
                  </div>
                </>
              ) : (
                <p className="text-sm text-gray-500">Selecciona una conversación</p>
              )}
            </div>

            {/* Messages */}
            <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-3">
              {messagesLoading && <p className="text-sm text-gray-500">Cargando mensajes...</p>}
              {!messagesLoading && selectedConversation?.other.id == null && selectedConversation && (
                <p className="text-sm text-gray-500">No se pudo resolver el ID del usuario (correo: {selectedConversation.other.correo}).</p>
              )}
              {!messagesLoading && selectedConversation && selectedConversation.other.id != null && messages.length === 0 && (
                <p className="text-sm text-gray-400">Aún no hay mensajes en esta conversación.</p>
              )}
              {!messagesLoading && messages.map((msg) => {
                const isMine = currentUserId != null && msg.remitenteId === currentUserId;
                const time = msg.fechaEnvio
                  ? new Date(msg.fechaEnvio).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" })
                  : "";
                return (
                  <div key={msg.id} className={`flex ${isMine ? "justify-end" : "justify-start"}`}>
                    <div
                      className={`max-w-xs px-4 py-2.5 rounded-2xl text-sm ${
                        isMine ? "bg-[#1B6B35] text-white rounded-tr-sm" : "bg-gray-100 text-gray-800 rounded-tl-sm"
                      }`}
                    >
                      <p className="leading-relaxed">{msg.contenido}</p>
                      {time && (
                        <p className={`text-xs mt-1 ${isMine ? "text-green-200" : "text-gray-400"}`}>{time}</p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Input */}
            <div className="p-3 border-t border-gray-100 flex gap-2">
              <input
                type="text"
                placeholder="Escribe un mensaje..."
                value={newMessage}
                onChange={(e) => setNewMessage(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && sendMessage()}
                className="flex-1 px-4 py-2.5 border border-gray-200 rounded-full text-sm focus:outline-none focus:border-[#1B6B35]"
                disabled={!selectedConversation || sending || selectedConversation.other.id == null}
              />
              <button
                onClick={sendMessage}
                className="w-10 h-10 bg-[#1B6B35] text-white rounded-full flex items-center justify-center hover:bg-[#155229] transition-colors flex-shrink-0"
                disabled={!selectedConversation || sending || selectedConversation.other.id == null}
              >
                <Send size={15} />
              </button>
            </div>
          </div>
        </div>
        )}
      </main>
    </div>
  );
}
