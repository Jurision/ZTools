using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

/**
 * Captures only plain physical middle-button clicks on a dedicated message thread.
 * All other mouse events are unconditionally forwarded. The callback never sends keys.
 */
sealed class MiddleButtonInput : IDisposable {
    public const int Message=0x8001;
    public const int RefreshedMessage=0x8002,RefreshFailedMessage=0x8003;
    const int Down=0x207,Up=0x208;
    delegate IntPtr HookProc(int code,IntPtr message,IntPtr data);
    [DllImport("user32.dll",SetLastError=true)] static extern IntPtr SetWindowsHookEx(int id,HookProc callback,IntPtr module,uint tid);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook,int code,IntPtr message,IntPtr data);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window,uint message,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern bool PostThreadMessage(uint thread,uint message,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint SendInput(uint count,INPUT[] events,int size);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [StructLayout(LayoutKind.Sequential)] struct MouseData { public int x,y;public uint mouseData,flags,time;public UIntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT {public uint type;public UNION data;}
    [StructLayout(LayoutKind.Explicit)] struct UNION {
        [FieldOffset(0)] public MouseData mouse;
    }

    internal struct Decision { public bool Swallow,Notify,NativeClick,NativeRelease,WheelRelease; }
    /**
     * Pure middle-button routing: never consumes left/right/scroll/side-button events.
     */
    internal sealed class Filter {
        bool down,native,wheel,cancelled,swiped;long pressedAt;IntPtr origin;
        int heldThreshold=300;
        public int HoldMs=300;
        public bool Pressed {get{return down;}}
        public bool Wheel {get{return wheel;}}
        /**
         * Enter a wheel session only for a continuous, unmodified hold.
         * @param now Monotonic clock.
         * @param busy Modifier, other button or Escape pressed.
         * @param foreground Current window handle.
         * @param connected Whether the launcher is listening.
         * @returns True once on entering the wheel.
         */
        public bool StartWheel(long now,bool busy,IntPtr foreground,bool connected,bool swipe=false){
            if(!down||native||cancelled)return false;
            if(busy||foreground!=origin){cancelled=true;wheel=false;return false;}
            // Keep the original hold and jitter thresholds. A fast drag is never a voice tap.
            if(connected&&swipe)swiped=true;
            if(!connected||wheel||(now-pressedAt<heldThreshold&&(!swipe||now-pressedAt<55)))return false;
            wheel=true;return true;
        }
        /**
         * Determines whether a held physical middle button has reached the native threshold.
         * @param now Monotonic time in milliseconds.
         * @param busy Whether modifiers or other conflicting buttons are held.
         * @param foreground Observed foreground window handle.
         * @returns Whether the condition is satisfied.
         */
        public bool NativeDue(long now,bool busy,IntPtr foreground){
            if(!down||wheel||cancelled||native||now-pressedAt<heldThreshold||busy||foreground!=origin)return false;
            native=true;return true;
        }
        /**
         * Routes only plain physical middle-button events, forwarding all unrelated mouse input.
         * @param code Native hook status code.
         * @param message Native message or message identifier.
         * @param injected Whether Windows marked this event as injected.
         * @param busy Whether modifiers or other conflicting buttons are held.
         * @param foreground Observed foreground window handle.
         * @param now Monotonic time in milliseconds.
         * @returns Routing decision for the current event.
         */
        public Decision Route(int code,int message,bool injected,bool busy,IntPtr foreground,long now){
            if(code<0||(message!=Down&&message!=Up)||injected)return new Decision();
            if(message==Down){
                if(down)return new Decision{Swallow=true};
                if(busy||foreground==IntPtr.Zero)return new Decision();
                heldThreshold=Math.Max(150,Math.Min(800,HoldMs));
                down=true;wheel=cancelled=native=swiped=false;pressedAt=now;origin=foreground;
                return new Decision{Swallow=true};
            }
            if(!down)return new Decision();
            down=false;
            if(native)return new Decision{Swallow=true,NativeRelease=true};
            bool valid=!cancelled&&!busy&&foreground==origin;
            if(wheel){wheel=false;return new Decision{Swallow=true,WheelRelease=valid};}
            return new Decision{Swallow=true,Notify=valid&&!swiped&&now-pressedAt<heldThreshold,NativeClick=valid&&now-pressedAt>=heldThreshold};
        }
    }

    /**
     * Reclaims middle-click precedence after WeType installs its per-recording mouse hook.
     * Two bounded attempts cover immediate and delayed installation without a polling hook race.
     */
    internal sealed class RearmSchedule {
        bool visible;int remaining;long next;
        /**
         * Updates visibility timing without registering hooks or generating input.
         * @param now Monotonic time in milliseconds.
         * @param shown Whether the identified voice panel is visible.
         * @returns Whether the condition is satisfied.
         */
        public bool Observe(long now,bool shown){
            if(!shown){visible=false;remaining=0;return false;}
            if(!visible){visible=true;remaining=2;next=now;}
            if(remaining==0||now<next)return false;
            remaining--;next=now+350;return true;
        }
    }

    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window,out uint id);
    IntPtr lastWindow;
    string[] cachedList;
    bool passthrough;
    internal static bool IsNative(string[] names,string name){
        return String.IsNullOrEmpty(name)||Array.Exists(names,s=>String.Equals(name+".exe",s,StringComparison.OrdinalIgnoreCase));
    }
    /**
     * Resolve the foreground process on transitions, outside the native callback.
     * @returns Nothing. Protected processes keep native input.
     */
    void RefreshExclusions(){
        var names=pipe.Excluded;
        if(names.Length==0){cachedList=null;return;}
        var window=GetForegroundWindow();
        if(names==cachedList&&window==lastWindow)return;
        lastWindow=window;cachedList=names;passthrough=true;
        try{
            uint id;GetWindowThreadProcessId(window,out id);
            if(id!=0)using(var process=Process.GetProcessById((int)id))passthrough=IsNative(names,process.ProcessName);
        }catch(Exception){passthrough=true;}
    }
    readonly IntPtr receiver;
    WheelPipe pipe;
    int startX,startY,scroll;
    bool useWheel=true,tapVoice=true;
    /** Accumulate high resolution wheel notches only during a visible gesture.
     * @param delta Signed vertical wheel displacement.
     * @param sum Remainder for this gesture.
     * @returns One direction or no page change.
     */
    internal static string ScrollPage(int delta,ref int sum){
        sum+=delta;
        if(Math.Abs(sum)<120)return null;
        string page=sum>0?"prev":"next";sum%=120;return page;
    }
    IntPtr owner;
    readonly Filter filter=new Filter();
    readonly RearmSchedule rearm=new RearmSchedule();
    readonly Stopwatch watch=Stopwatch.StartNew();
    readonly ManualResetEvent ready=new ManualResetEvent(false);
    readonly Thread thread;
    HookProc callback;IntPtr hook,queueWindow;uint threadId;Exception error;bool deferredRearm,nativeDown;

    /**
     * Sends native middle-button input outside the mouse callback and tracks owned presses.
     * @param flags Native middle-button input flags.
     * @returns No value.
     */
    void NativeMouse(uint flags){
        var input=new INPUT{type=0,data=new UNION{mouse=new MouseData{flags=flags}}};
        if(SendInput(1,new[]{input},Marshal.SizeOf(typeof(INPUT)))==1){if(flags==0x20)nativeDown=true;else nativeDown=false;}
    }
    // Compare only physical positions from the same low-level mouse stream, even across DPI changes.
    bool moved;
    internal static bool Swipe(int x,int y,int startX,int startY){
        long dx=(long)x-startX,dy=(long)y-startY;
        return dx*dx+dy*dy>=48*48;
    }
    // Optional single-launch diagnostics. Never write to disk on the hook thread.
    readonly string traceFile=Environment.GetEnvironmentVariable("ZTOOLS_WHEEL_STATUS_FILE");
    int traces;
    void Mark(string phase){
        if(String.IsNullOrEmpty(traceFile)||traces>=80||watch.ElapsedMilliseconds>3600000)return;
        int number=++traces;
        ThreadPool.QueueUserWorkItem(_=>{
            try{lock(watch)System.IO.File.AppendAllText(traceFile,number+" "+phase+Environment.NewLine);}catch(System.IO.IOException){}catch(UnauthorizedAccessException){}
        });
    }
    // Electron converts the wire coordinates from physical pixels to DIP once.
    // Set the context on this dedicated input thread before creating any HWND or hook.
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern IntPtr GetThreadDpiAwarenessContext();
    [DllImport("user32.dll")] static extern int GetAwarenessFromDpiAwarenessContext(IntPtr context);
    internal static IntPtr UseMonitorPixels(){
        try{
            var previous=SetThreadDpiAwarenessContext(new IntPtr(-4));
            return previous!=IntPtr.Zero?previous:SetThreadDpiAwarenessContext(new IntPtr(-3));
        }catch(EntryPointNotFoundException){return IntPtr.Zero;}
    }
    bool reportedVisible;
    void Begin(){
        reportedVisible=false;
        Mark("begin");
        pipe.Send("begin",startX,startY,owner);
    }
    void NativeTick(){
        RefreshExclusions();
        // A retained overlay never takes focus. Observe Escape only for this live session.
        if(pipe.Retained&&(Held(27)||filter.Pressed||GetForegroundWindow()!=owner)){
            pipe.Retained=false;
            pipe.Send("cancel",0,0,owner);
        }
        if(filter.Pressed){
            bool active=filter.Wheel;
            bool busy=Busy()||Held(27);
            var now=watch.ElapsedMilliseconds;var window=GetForegroundWindow();
            // A stationary hold never depends on a successful cursor query or swipe.
            if(filter.StartWheel(now,busy,window,pipe.Connected&&useWheel,moved))Begin();
            if(active&&!filter.Wheel){Mark("cancel");pipe.Send("cancel",0,0,owner);}
            if(filter.Wheel&&pipe.Visible&&!reportedVisible){Mark("visible");reportedVisible=true;}
            if(filter.Wheel&&!pipe.Visible&&reportedVisible){Mark("early-hide");reportedVisible=false;}
            // Restore the previous long-press behavior if ZTools is not running.
            if((!pipe.Connected||!useWheel)&&filter.NativeDue(now,busy,window))NativeMouse(0x20);
        }
        // Retry a failed release; never leave our synthetic middle press held after physical release.
        if(nativeDown&&!filter.Pressed)NativeMouse(0x40);
    }
    /**
     * Replays a queued native middle click or release on the hook message thread.
     * @param kind Queued native click or release action.
     * @returns No value.
     */
    void Replay(int kind){
        if(kind==1){NativeMouse(0x20);if(nativeDown)NativeMouse(0x40);}
        if(kind==2&&nativeDown)NativeMouse(0x40);
    }

    /**
     * Queues at most two hook refreshes for each newly observed voice session.
     * @param now Monotonic time in milliseconds.
     * @param shown Whether the identified voice panel is visible.
     * @returns No value.
     */
    public void ObserveVoice(long now,bool shown){
        if(rearm.Observe(now,shown)&&queueWindow!=IntPtr.Zero)PostMessage(queueWindow,Message,IntPtr.Zero,IntPtr.Zero);
    }

    /**
     * Installs the replacement hook before removing the old one, deferring while held.
     * @returns No value.
     */
    void Refresh(){
        if(filter.Pressed){deferredRearm=true;return;}
        deferredRearm=false;
        var replacement=SetWindowsHookEx(14,callback,GetModuleHandle(null),0);
        if(replacement==IntPtr.Zero){PostMessage(receiver,RefreshFailedMessage,new IntPtr(Marshal.GetLastWin32Error()),IntPtr.Zero);return;}
        var previous=hook;hook=replacement;
        if(previous!=IntPtr.Zero)UnhookWindowsHookEx(previous);
        PostMessage(receiver,RefreshedMessage,IntPtr.Zero,IntPtr.Zero);
    }

    /**
     * Starts a dedicated middle-button message thread and checks initialization.
     * @param window Native window handle.
     * @returns No value.
     * @throws Exception when validation or native initialization fails.
     */
    public MiddleButtonInput(IntPtr window){
        receiver=window;thread=new Thread(Run){IsBackground=true,Name="MiddleButtonInput"};
        thread.SetApartmentState(ApartmentState.STA);thread.Start();
        if(!ready.WaitOne(2000)){Dispose();throw new Exception("Middle-button listener initialization timeout");}
        if(error!=null){Dispose();throw new Exception("Middle-button listener unavailable",error);}
    }
    /**
     * Checks whether a virtual key is currently pressed.
     * @param key Virtual key or action key identifier.
     * @returns Whether the condition is satisfied.
     */
    static bool Held(int key){return (GetAsyncKeyState(key)&0x8000)!=0;}
    /**
     * Checks modifiers and primary buttons before capturing a plain middle gesture.
     * @returns Whether the condition is satisfied.
     */
    static bool Busy(){return Held(0x10)||Held(0x11)||Held(0x12)||Held(0x5b)||Held(0x5c)||Held(0x01)||Held(0x02);}
    /**
     * Routes a mouse callback without disk access, process queries, waits or input injection.
     * @param code Native hook status code.
     * @param message Native message or message identifier.
     * @param data Pointer to the native mouse event.
     * @returns Native handle or callback result.
     */
    IntPtr Handle(int code,IntPtr message,IntPtr data){
        // Always pass primary and side buttons; consume physical scrolling only on a visible wheel.
        int kind=message.ToInt32();
        if(code>=0&&kind==0x20a&&pipe!=null&&pipe.Visible&&pipe.Connected&&(filter.Wheel||pipe.Retained)&&GetForegroundWindow()==owner){
            try{
                var packet=(MouseData)Marshal.PtrToStructure(data,typeof(MouseData));
                if((packet.flags&3)==0){
                    var direction=ScrollPage(unchecked((short)(packet.mouseData>>16)),ref scroll);
                    if(direction!=null)pipe.Send(direction,packet.x,packet.y,owner);
                    return new IntPtr(1);
                }
            }catch{}
        }
        if(code>=0&&kind==0x200&&filter.Pressed&&!filter.Wheel&&useWheel){
            if((Marshal.ReadInt32(data,12)&3)==0)
                moved=Swipe(Marshal.ReadInt32(data),Marshal.ReadInt32(data,4),startX,startY);
        }
        if(code<0||(kind!=Down&&kind!=Up))return CallNextHookEx(hook,code,message,data);
        try{
            var native=(MouseData)Marshal.PtrToStructure(data,typeof(MouseData));
            bool active=filter.Wheel,wasDown=filter.Pressed;
            var window=GetForegroundWindow();
            if((native.flags&3)==0)Mark(kind==Down?"down":"up");
            if(kind==Down&&!wasDown&&pipe!=null){
                // Pass through the entire physical pair if focus changed since the last tick.
                var names=pipe.Excluded;
                if(names.Length!=0&&(names!=cachedList||lastWindow!=window||passthrough))return CallNextHookEx(hook,code,message,data);
                useWheel=pipe.HoldWheel;tapVoice=pipe.TapVoice;scroll=0;
                if(!useWheel&&!tapVoice)return CallNextHookEx(hook,code,message,data);
                filter.HoldMs=pipe.HoldMs;
            }
            // A fast release can precede the next 15ms tick. Queue both edges in order.
            if(kind==Up&&wasDown&&!active&&(native.flags&3)==0&&filter.StartWheel(watch.ElapsedMilliseconds,Busy()||Held(27),window,pipe.Connected&&useWheel,Swipe(native.x,native.y,startX,startY))){
                active=true;Begin();
            }
            var decision=filter.Route(code,kind,(native.flags&3)!=0,Busy()||Held(27),window,watch.ElapsedMilliseconds);
            if(!wasDown&&filter.Pressed){moved=false;Mark(!useWheel?"disabled":pipe.Connected?"armed":"disconnected");startX=native.x;startY=native.y;owner=window;}
            if(active&&!filter.Wheel)Mark(decision.WheelRelease?"end":"abort");
            if(active&&!filter.Wheel)pipe.Send(decision.WheelRelease?"end":"cancel",native.x,native.y,owner);
            if(decision.Notify&&tapVoice)PostMessage(receiver,Message,IntPtr.Zero,IntPtr.Zero);
            if((decision.NativeClick&&(!pipe.Connected||!useWheel))||(decision.Notify&&!tapVoice))PostMessage(queueWindow,RefreshedMessage,new IntPtr(1),IntPtr.Zero);
            if(decision.NativeRelease)PostMessage(queueWindow,RefreshedMessage,new IntPtr(2),IntPtr.Zero);
            if(kind==Up&&deferredRearm)PostMessage(queueWindow,Message,IntPtr.Zero,IntPtr.Zero);
            if(decision.Swallow)return new IntPtr(1);
        }catch{
            // Fail open: an unexpected failure must not block normal mouse input.
        }
        return CallNextHookEx(hook,code,message,data);
    }
    /**
     * Owns the hook message loop and releases synthetic presses and hooks when it exits.
     * @returns No value.
     * @throws Exception when validation or native initialization fails.
     */
    void Run(){
        try{
            UseMonitorPixels();
            pipe=new WheelPipe("ZTools.Wheel."+Environment.UserName);
            Mark("listener");threadId=GetCurrentThreadId();callback=Handle;
            hook=SetWindowsHookEx(14,callback,GetModuleHandle(null),0);
            if(hook==IntPtr.Zero)throw new Exception("SetWindowsHookEx error "+Marshal.GetLastWin32Error());
            // Establish the thread's queue before signalling readiness.
            using(var context=new ApplicationContext()){
                using(var queue=new NativeWindowQueue(Refresh,Replay))
                using(var timer=new System.Windows.Forms.Timer()) {
                    queueWindow=queue.Handle;timer.Interval=15;timer.Tick+=(s,e)=>NativeTick();timer.Start();ready.Set();Application.Run(context);
                }
            }
        }catch(Exception ex){error=ex;ready.Set();}
        finally{if(pipe!=null)pipe.Dispose();if(nativeDown)NativeMouse(0x40);if(hook!=IntPtr.Zero){UnhookWindowsHookEx(hook);hook=IntPtr.Zero;}}
    }
    sealed class NativeWindowQueue:NativeWindow,IDisposable{
        readonly Action refresh;readonly Action<int> replay;
        /**
         * Creates the message-only window for deferred hook refresh and native replay.
         * @param action Action name or deferred refresh callback.
         * @param replayAction Deferred native mouse replay callback.
         * @returns No value.
         */
        public NativeWindowQueue(Action action,Action<int> replayAction){refresh=action;replay=replayAction;CreateHandle(new CreateParams{Caption="MiddleButtonInputQueue",Parent=new IntPtr(-3)});}
        /**
         * Dispatches internal messages and forwards ordinary window messages to the base handler.
         * @param m Window message to dispatch.
         * @returns No value.
         */
        protected override void WndProc(ref System.Windows.Forms.Message m){if(m.Msg==MiddleButtonInput.Message)refresh();if(m.Msg==MiddleButtonInput.RefreshedMessage)replay(m.WParam.ToInt32());base.WndProc(ref m);}
        /**
         * Releases owned timers, window handles or hook-thread resources.
         * @returns No value.
         */
        public void Dispose(){DestroyHandle();}
    }
    /**
     * Releases owned timers, window handles or hook-thread resources.
     * @returns No value.
     */
    public void Dispose(){if(threadId!=0)PostThreadMessage(threadId,0x12,IntPtr.Zero,IntPtr.Zero);if(Thread.CurrentThread!=thread)thread.Join(500);}

    /**
     * Runs pure regression checks without creating windows, hooks, hotkeys or runtime files.
     * @returns Assertion count or operation status.
     * @throws Exception when validation or native initialization fails.
     */
    public static int Tests(){
        int count=0;Action<bool,string> check=(ok,name)=>{if(!ok)throw new Exception("Middle-button test failed: "+name);count++;};
        var f=new Filter();IntPtr a=new IntPtr(1),b=new IntPtr(2);
        int[] passthrough={0x200,0x201,0x202,0x203,0x204,0x205,0x206,0x20a,0x20b,0x20c,0x20e};
        foreach(int message in passthrough){var d=f.Route(0,message,false,false,a,0);check(!d.Swallow&&!d.Notify,"unrelated message "+message);}
        check(!f.Route(-1,Down,false,false,a,0).Swallow,"negative hook code forwarded");
        check(!f.Route(0,Down,true,false,a,0).Swallow,"injected middle forwarded");
        check(!f.Route(0,Down,false,true,a,0).Swallow,"modified middle forwarded");
        check(!f.Route(0,Up,false,false,a,1).Swallow,"unowned release forwarded");
        check(!f.Route(0,Down,false,false,IntPtr.Zero,2).Swallow,"unknown foreground forwarded");
        var down=f.Route(0,Down,false,false,a,10);check(down.Swallow&&!down.Notify,"down swallowed without keys or notification");
        check(!f.Route(0,Down,false,false,a,20).Notify,"repeat down cannot activate");
        foreach(int message in passthrough){var d=f.Route(0,message,false,false,a,30);check(!d.Swallow&&!d.Notify,"unrelated message while middle held "+message);}
        var up=f.Route(0,Up,false,false,a,50);check(up.Swallow&&up.Notify,"release posts exactly one notification");
        check(!f.Route(0,Up,false,false,a,60).Notify,"repeat release cannot activate");
        f.Route(0,Down,false,false,a,100);check(!f.Route(0,Up,false,false,b,150).Notify,"focus changed during press");
        f.Route(0,Down,false,false,a,200);check(!f.Route(0,Up,false,true,a,220).Notify,"modifier pressed mid gesture");
        f.Route(0,Down,false,false,a,300);var longClick=f.Route(0,Up,false,false,a,2000);check(!longClick.Notify&&longClick.NativeClick,"long release uses native click if timer delayed");
        f.Route(0,Down,false,false,a,2100);check(!f.NativeDue(2399,false,a),"before 300ms no native down");
        check(f.NativeDue(2400,false,a),"at 300ms native down");
        check(!f.NativeDue(2500,false,a),"native down once while holding");
        var release=f.Route(0,Up,false,false,b,2700);check(release.Swallow&&release.NativeRelease&&!release.Notify,"release native hold even after focus changes");
        check(!f.Route(0,Up,false,false,b,2800).NativeRelease,"native up once");
        f.Route(0,Down,false,false,a,3000);check(!f.NativeDue(3400,true,a),"modifier blocks native start");
        check(!f.NativeDue(3400,false,b),"focus change blocks native start");
        check(!f.Route(0,Up,false,false,b,3500).NativeClick,"cancelled long gesture cannot click elsewhere");
        f.Route(0,Down,false,false,a,4000);var boundary=f.Route(0,Up,false,false,a,4300);check(boundary.NativeClick&&!boundary.Notify,"release at threshold is native not voice");
        check(Marshal.SizeOf(typeof(INPUT))==40,"native mouse INPUT size");
        int ticks=0;
        check(ScrollPage(-60,ref ticks)==null&&ScrollPage(-60,ref ticks)=="next"&&ScrollPage(120,ref ticks)=="prev","wheel notches");
        check(WheelPipe.ParseVoice("Ctrl+Ctrl+X")==null&&WheelPipe.ParseVoice("Ctrl+Alt+B")[2]==66,"voice grammar");
        var exclusion=WheelPipe.Decode(System.Text.Encoding.UTF8.GetBytes("游戏.exe|blender.exe"));
        check(IsNative(exclusion,"Blender")&&IsNative(exclusion,"游戏")&&!IsNative(exclusion,"blend")&&IsNative(exclusion,null),"native app exclusions");
        check(WheelPipe.Decode(new byte[0]).Length==0,"remove all exclusions");
        var clock=Stopwatch.StartNew();for(int i=0;i<100000;i++)f.Route(0,0x200,false,false,a,i);
        check(clock.ElapsedMilliseconds<100,"100000 mouse move routing calls under 100ms");
        f.Route(0,Down,false,false,a,5000);
        check(!f.StartWheel(5299,false,a,true)&&f.StartWheel(5300,false,a,true),"300 ms wheel");
        check(!f.NativeDue(5350,false,a)&&!f.StartWheel(5350,false,a,true),"no duplicate wheel or native press");
        var end=f.Route(0,Up,false,false,a,5400);
        check(end.WheelRelease&&!end.Notify&&!end.NativeClick,"release only wheel");
        f.Route(0,Down,false,false,a,6000);f.StartWheel(6300,false,a,true);
        check(!f.StartWheel(6350,true,a,true)&&!f.Wheel&&!f.Route(0,Up,false,false,a,6500).WheelRelease,"Escape cancels");
        check(!f.Route(0,Down,false,true,a,6600).Swallow&&!f.Route(0,Up,false,false,a,6700).Swallow,"Shift native pair");
        f.Route(0,Down,false,false,a,7000);
        check(!f.StartWheel(7300,false,a,false)&&f.NativeDue(7300,false,a),"launcher absent native fallback");
        f.Route(0,Up,false,false,a,7350);
        f.HoldMs=800;
        f.Route(0,Down,false,false,a,8000);
        f.HoldMs=150;
        check(!f.StartWheel(8799,false,a,true)&&f.Route(0,Up,false,false,a,8799).Notify,"delay frozen during pending gesture");
        f.Route(0,Down,false,false,a,9000);
        check(!f.StartWheel(9149,false,a,true)&&f.StartWheel(9150,false,a,true),"new delay next press");
        check(f.Route(0,Up,false,false,a,9200).WheelRelease,"custom hold releases once");
        f.Route(0,Down,false,false,a,10000);
        check(!f.StartWheel(10030,false,a,true,true)&&f.StartWheel(10100,false,a,true,true),"swipe early but reject jitter");
        check(f.Route(0,Up,false,false,a,10101).WheelRelease,"single immediate release");
        f.Route(0,Down,false,false,a,10200);
        f.StartWheel(10240,false,a,true,true);
        check(!f.Route(0,Up,false,false,a,10240).Notify,"a fast swipe cannot start voice");
        f.Route(0,Down,false,false,a,10300);
        check(f.Route(0,Up,false,false,a,10340).Notify,"fresh short tap after a swipe starts voice");
        f.Route(0,Down,false,false,a,10400);
        check(f.StartWheel(10455,false,a,true,true)&&f.Route(0,Up,false,false,a,10455).WheelRelease,"55ms swipe releases once");
        var oldDpi=UseMonitorPixels();
        try{check(oldDpi!=IntPtr.Zero&&GetAwarenessFromDpiAwarenessContext(GetThreadDpiAwarenessContext())==2,"wheel uses monitor pixels");}
        finally{if(oldDpi!=IntPtr.Zero)SetThreadDpiAwarenessContext(oldDpi);}
        check(!Swipe(3045,1501,3044,1500)&&Swipe(-98,0,-50,0),"physical DPI independent displacement");
        f.Route(0,Down,false,false,a,11000);
        check(!f.StartWheel(11060,false,a,true,false)&&f.StartWheel(11900,false,a,true,false),"stationary hold after rapid swipe");
        check(f.Route(0,Up,false,false,a,12100).WheelRelease,"stationary hold ends once");
        var schedule=new RearmSchedule();
        check(!schedule.Observe(0,false),"no rearm without voice");
        check(schedule.Observe(100,true),"new voice session reclaims priority");
        check(!schedule.Observe(200,true),"no continuous reinstalls");
        check(!schedule.Observe(449,true),"delayed rearm waits");
        check(schedule.Observe(450,true),"bounded second rearm covers delayed hook");
        check(!schedule.Observe(5000,true),"stable recording no hook race");
        check(!schedule.Observe(5100,false),"closed session resets");
        check(schedule.Observe(5200,true),"next recording rearmed");
        check(!schedule.Observe(5300,false),"early closing cancels pending rearm");
        check(!schedule.Observe(6000,false),"no delayed rearm after close");
        check(schedule.Observe(6100,true),"manual recording receives protection too");
        return count;
    }
}
