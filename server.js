/**
 * 俄罗斯方块 - WebSocket 联机服务器
 * 支持：房间管理、实时对战、攻击转发
 */

const WebSocket = require('ws');
const http = require('http');

// 配置 - 使用环境变量
const PORT = process.env.PORT || 3000;
const MAX_ROOM_SIZE = 2;
const ROOM_CLEANUP_INTERVAL = 60000;

// 游戏状态
const rooms = new Map();
const playerToRoom = new Map();

// 生成房间ID
function generateRoomId() {
  return Math.random().toString(36).substring(2, 8).toUpperCase();
}

// 生成玩家ID
function generatePlayerId() {
  return Math.random().toString(36).substring(2, 10);
}

// 广播给房间内所有玩家
function broadcast(roomId, message, excludeWs = null) {
  const room = rooms.get(roomId);
  if (!room) return;
  
  room.players.forEach(player => {
    if (player.ws !== excludeWs && player.ws.readyState === WebSocket.OPEN) {
      player.ws.send(JSON.stringify(message));
    }
  });
}

// 发送给指定玩家
function sendTo(ws, message) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

// 创建房间
function createRoom(ws, playerName) {
  const roomId = generateRoomId();
  const playerId = generatePlayerId();
  
  const room = {
    id: roomId,
    players: [{
      id: playerId,
      ws: ws,
      name: playerName,
      ready: false,
      isHost: true
    }],
    gameState: 'waiting',
    createdAt: Date.now(),
    seed: Math.floor(Math.random() * 1000000)
  };
  
  rooms.set(roomId, room);
  playerToRoom.set(ws, roomId);
  
  sendTo(ws, {
    type: 'roomCreated',
    roomId: roomId,
    playerId: playerId,
    isHost: true
  });
  
  console.log(`[创建房间] ${roomId} - 玩家: ${playerName}`);
  return roomId;
}

// 加入房间
function joinRoom(ws, roomId, playerName) {
  const room = rooms.get(roomId);
  
  if (!room) {
    sendTo(ws, { type: 'error', message: '房间不存在' });
    return false;
  }
  
  if (room.players.length >= MAX_ROOM_SIZE) {
    sendTo(ws, { type: 'error', message: '房间已满' });
    return false;
  }
  
  if (room.gameState !== 'waiting') {
    sendTo(ws, { type: 'error', message: '游戏已开始' });
    return false;
  }
  
  const playerId = generatePlayerId();
  room.players.push({
    id: playerId,
    ws: ws,
    name: playerName,
    ready: false,
    isHost: false
  });
  
  playerToRoom.set(ws, roomId);
  
  sendTo(ws, {
    type: 'roomJoined',
    roomId: roomId,
    playerId: playerId,
    isHost: false,
    seed: room.seed
  });
  
  broadcast(roomId, {
    type: 'playerJoined',
    player: {
      id: playerId,
      name: playerName,
      ready: false
    }
  }, ws);
  
  const otherPlayers = room.players
    .filter(p => p.ws !== ws)
    .map(p => ({ id: p.id, name: p.name, ready: p.ready }));
  
  sendTo(ws, {
    type: 'roomInfo',
    players: otherPlayers,
    gameState: room.gameState
  });
  
  console.log(`[加入房间] ${roomId} - 玩家: ${playerName}`);
  return true;
}

// 离开房间
function leaveRoom(ws) {
  const roomId = playerToRoom.get(ws);
  if (!roomId) return;
  
  const room = rooms.get(roomId);
  if (!room) {
    playerToRoom.delete(ws);
    return;
  }
  
  const playerIndex = room.players.findIndex(p => p.ws === ws);
  if (playerIndex === -1) return;
  
  const player = room.players[playerIndex];
  room.players.splice(playerIndex, 1);
  playerToRoom.delete(ws);
  
  console.log(`[离开房间] ${roomId} - 玩家: ${player.name}`);
  
  if (room.players.length === 0) {
    rooms.delete(roomId);
    console.log(`[删除房间] ${roomId} - 房间已空`);
  } else {
    broadcast(roomId, {
      type: 'playerLeft',
      playerId: player.id
    });
    
    if (player.isHost && room.players.length > 0) {
      room.players[0].isHost = true;
      broadcast(roomId, {
        type: 'hostChanged',
        newHostId: room.players[0].id
      });
    }
    
    if (room.gameState === 'playing') {
      room.gameState = 'ended';
      broadcast(roomId, {
        type: 'gameEnded',
        reason: 'playerLeft',
        winner: room.players[0].id
      });
    }
  }
}

// 玩家准备
function setReady(ws, ready) {
  const roomId = playerToRoom.get(ws);
  if (!roomId) return;
  
  const room = rooms.get(roomId);
  if (!room) return;
  
  const player = room.players.find(p => p.ws === ws);
  if (!player) return;
  
  player.ready = ready;
  
  broadcast(roomId, {
    type: 'playerReady',
    playerId: player.id,
    ready: ready
  });
  
  const allReady = room.players.length === MAX_ROOM_SIZE && 
                   room.players.every(p => p.ready);
  
  if (allReady && room.gameState === 'waiting') {
    startGame(roomId);
  }
}

// 开始游戏
function startGame(roomId) {
  const room = rooms.get(roomId);
  if (!room) return;
  
  room.gameState = 'playing';
  room.startTime = Date.now();
  room.seed = Math.floor(Math.random() * 1000000);
  
  broadcast(roomId, {
    type: 'gameStarted',
    seed: room.seed,
    players: room.players.map(p => ({
      id: p.id,
      name: p.name
    }))
  });
  
  console.log(`[游戏开始] ${roomId} - 种子: ${room.seed}`);
}

// 游戏状态更新
function updateGameState(ws, data) {
  const roomId = playerToRoom.get(ws);
  if (!roomId) return;
  
  const room = rooms.get(roomId);
  if (!room || room.gameState !== 'playing') return;
  
  const player = room.players.find(p => p.ws === ws);
  if (!player) return;
  
  broadcast(roomId, {
    type: 'gameStateUpdate',
    playerId: player.id,
    board: data.board,
    score: data.score,
    level: data.level,
    lines: data.lines,
    currentPiece: data.currentPiece,
    nextPiece: data.nextPiece,
    gameOver: data.gameOver
  }, ws);
  
  if (data.gameOver) {
    handleGameOver(roomId, player.id);
  }
}

// 发送攻击
function sendAttack(ws, lines) {
  const roomId = playerToRoom.get(ws);
  if (!roomId) return;
  
  const room = rooms.get(roomId);
  if (!room || room.gameState !== 'playing') return;
  
  const attacker = room.players.find(p => p.ws === ws);
  if (!attacker) return;
  
  const target = room.players.find(p => p.ws !== ws);
  if (!target) return;
  
  sendTo(target.ws, {
    type: 'receiveAttack',
    lines: lines,
    from: attacker.name
  });
  
  console.log(`[攻击] ${roomId} - ${attacker.name} -> ${target.name}: ${lines}行`);
}

// 处理游戏结束
function handleGameOver(roomId, loserId) {
  const room = rooms.get(roomId);
  if (!room) return;
  
  room.gameState = 'ended';
  
  const winner = room.players.find(p => p.id !== loserId);
  
  broadcast(roomId, {
    type: 'gameEnded',
    reason: 'gameOver',
    winner: winner ? winner.id : null,
    loser: loserId
  });
  
  console.log(`[游戏结束] ${roomId} - 获胜者: ${winner ? winner.name : '无'}`);
}

// 获取房间列表
function getRoomList(ws) {
  const roomList = Array.from(rooms.values())
    .filter(r => r.gameState === 'waiting' && r.players.length < MAX_ROOM_SIZE)
    .map(r => ({
      id: r.id,
      playerCount: r.players.length,
      hostName: r.players[0]?.name || '未知'
    }));
  
  sendTo(ws, {
    type: 'roomList',
    rooms: roomList
  });
}

// 清理空房间
function cleanupRooms() {
  const now = Date.now();
  for (const [roomId, room] of rooms) {
    if (room.players.length === 0 || 
        (room.gameState === 'waiting' && now - room.createdAt > 3600000)) {
      rooms.delete(roomId);
      console.log(`[清理房间] ${roomId}`);
    }
  }
}

setInterval(cleanupRooms, ROOM_CLEANUP_INTERVAL);

// 创建 HTTP 服务器
const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  
  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }
  
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ 
    status: 'ok', 
    message: 'Tetris WebSocket Server',
    rooms: rooms.size,
    players: Array.from(rooms.values()).reduce((sum, r) => sum + r.players.length, 0)
  }));
});

// 创建 WebSocket 服务器
const wss = new WebSocket.Server({ server });

wss.on('connection', (ws) => {
  console.log('[连接] 新玩家连接');
  
  ws.on('message', (message) => {
    try {
      const data = JSON.parse(message);
      
      switch (data.type) {
        case 'createRoom':
          createRoom(ws, data.playerName || '玩家');
          break;
        case 'joinRoom':
          joinRoom(ws, data.roomId, data.playerName || '玩家');
          break;
        case 'leaveRoom':
          leaveRoom(ws);
          break;
        case 'ready':
          setReady(ws, data.ready);
          break;
        case 'startGame':
          const roomId = playerToRoom.get(ws);
          if (roomId) {
            const room = rooms.get(roomId);
            const player = room?.players.find(p => p.ws === ws);
            if (player?.isHost) {
              startGame(roomId);
            }
          }
          break;
        case 'gameState':
          updateGameState(ws, data);
          break;
        case 'attack':
          sendAttack(ws, data.lines);
          break;
        case 'getRoomList':
          getRoomList(ws);
          break;
        case 'ping':
          sendTo(ws, { type: 'pong' });
          break;
        default:
          console.log('[未知消息]', data.type);
      }
    } catch (err) {
      console.error('[消息处理错误]', err);
    }
  });
  
  ws.on('close', () => {
    console.log('[断开] 玩家断开连接');
    leaveRoom(ws);
  });
  
  ws.on('error', (err) => {
    console.error('[WebSocket错误]', err);
    leaveRoom(ws);
  });
  
  sendTo(ws, {
    type: 'connected',
    message: '欢迎来到俄罗斯方块联机服务器'
  });
});

// 启动服务器
server.listen(PORT, () => {
  console.log(`
╔════════════════════════════════════════╗
║     俄罗斯方块联机服务器已启动          ║
╠════════════════════════════════════════╣
║  HTTP:  http://localhost:${PORT}          ║
║  WS:    ws://localhost:${PORT}            ║
╚════════════════════════════════════════╝
  `);
});

// 优雅关闭
process.on('SIGINT', () => {
  console.log('\n[关闭] 正在关闭服务器...');
  wss.close(() => {
    server.close(() => {
      process.exit(0);
    });
  });
});
