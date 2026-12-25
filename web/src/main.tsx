import { render } from 'preact';
import { PlayerPage } from './player/PlayerPage';
import { RemotePage } from './remote/RemotePage';
import { connectRoomSocket, roomStore } from './state/store';

const isRemote = window.location.pathname.startsWith('/remote');
document.title = isRemote ? '麦动 KTV 手机点歌' : '麦动 KTV';
connectRoomSocket(roomStore);
render(isRemote ? <RemotePage /> : <PlayerPage />, document.getElementById('app')!);
