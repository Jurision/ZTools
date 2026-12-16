using System;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;

// One local connection means "an app was clicked". No payload, persistent listener or mouse hook.
sealed class SearchClickSession {
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe,out uint pid);

    internal sealed class State {
        readonly long started;
        readonly IntPtr search;
        IntPtr observed;
        bool sent;
        long deadline=long.MaxValue;
        public bool Closed {get;private set;}

        /**
         * Bind the physical start to the exact launcher window.
         * @param now Monotonic start time.
         * @param window Search window.
         * @returns No value.
         */
        public State(long now,IntPtr window){started=now;search=window;}

        /**
         * Consume one click only while the same recording and foreground remain active.
         * @param now Monotonic time in milliseconds.
         * @param foreground Current foreground window.
         * @param panel Verified visible voice window or zero.
         * @param clicked Whether the owning launcher connected.
         * @returns True only on the transition to requesting a stop.
         */
        public bool Step(long now,IntPtr foreground,IntPtr panel,bool clicked){
            if(Closed)return false;
            if(clicked && deadline==long.MaxValue)deadline=now+380;
            // A closed or replaced panel invalidates ownership, even before any click.
            if(foreground!=search || now>=deadline ||
                (observed==IntPtr.Zero ? now-started>=1800 : observed!=panel)){
                Closed=true;return false;
            }
            observed=panel;
            if(panel==IntPtr.Zero||!clicked||sent)return false;
            sent=true;return true;
        }
    }

    NamedPipeServerStream pipe;
    IAsyncResult waiting;
    State state;
    uint owner;
    public IntPtr Window {get;private set;}
    public bool NeedsCheck {get{return pipe!=null && (waiting==null || waiting.IsCompleted);}}

    /**
     * Accept a single local connection asynchronously on the existing helper timer.
     * @param now Monotonic time in milliseconds.
     * @param window Search window that received the voice chord.
     * @param pid Its Electron main process.
     * @returns No value. Pipe unavailability leaves manual controls intact.
     */
    public void Open(long now,IntPtr window,uint pid){
        Close();
        if(pid==0)return;
        try{
            var security=new PipeSecurity();
            using(var identity=WindowsIdentity.GetCurrent()){
                security.AddAccessRule(new PipeAccessRule(identity.User,PipeAccessRights.FullControl,AccessControlType.Allow));
            }
            security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid,null),PipeAccessRights.FullControl,AccessControlType.Deny));
            owner=pid;Window=window;state=new State(now,window);
            pipe=new NamedPipeServerStream("ZTools.SearchVoice."+pid,PipeDirection.InOut,1,
                PipeTransmissionMode.Byte,PipeOptions.Asynchronous,512,512,security);
            waiting=pipe.BeginWaitForConnection(null,null);
        }catch{Close();}
    }

    /**
     * Validate client process ownership before requesting the existing guarded stop.
     * @param now Monotonic time in milliseconds.
     * @param foreground Current foreground window.
     * @param panel Current verified voice panel.
     * @returns Whether to queue the normal stop gesture.
     */
    public bool Poll(long now,IntPtr foreground,IntPtr panel){
        if(pipe==null)return false;
        try{
            if(waiting!=null && waiting.IsCompleted){
                pipe.EndWaitForConnection(waiting);
                waiting=null;
                uint client;
                if(!GetNamedPipeClientProcessId(pipe.SafePipeHandle,out client)||client!=owner){
                    Close();return false;
                }
            }
            bool request=state.Step(now,foreground,panel,waiting==null);
            if(state.Closed)Close();
            return request;
        }catch{Close();return false;}
    }

    /**
     * Release the client by closing the pipe; never wait for client data.
     * @returns No value.
     */
    public void Close(){
        if(pipe!=null)pipe.Dispose();
        pipe=null;waiting=null;state=null;
    }
}
