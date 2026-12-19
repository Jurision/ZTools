using System;
using System.IO;
using System.IO.Pipes;
using System.Threading;
using System.Collections.Concurrent;
using System.Security.AccessControl;
using System.Security.Principal;

// One local user, one active reader. Never accept commands or paths from the pipe.
sealed class WheelPipe : IDisposable {
    readonly object gate=new object();
    volatile BlockingCollection<string> output;
    NamedPipeServerStream server;
    volatile bool stopped;
    public volatile int HoldMs=300;
    public volatile bool Retained;
    public volatile string[] Excluded=new string[0];
    internal static string[] Decode(byte[] input) {
        return System.Text.Encoding.UTF8.GetString(input).Split(new[]{'|'},StringSplitOptions.RemoveEmptyEntries);
    }
    /**
     * Read a bounded UTF-8 exclusion list or a hold time in units of ten milliseconds. The hook never blocks on IPC.
     * @param stream Current local connection.
     * @returns Completes when the launcher disconnects.
     */
    async System.Threading.Tasks.Task ReadSettings(NamedPipeServerStream stream){
        var data=new byte[1024];
        var list=new MemoryStream();
        bool reading=false;
        try{
            int count;
            while((count=await stream.ReadAsync(data,0,data.Length).ConfigureAwait(false))>0){
                for(int i=0;i<count;i++){
                    byte b=data[i];
                    if(b==0){list.SetLength(0);reading=true;}
                    else if(reading){
                        if(b==10){Excluded=Decode(list.ToArray());reading=false;}
                        else if(list.Length<65535)list.WriteByte(b);
                        else return;
                    }else if(b==254||b==255)Retained=b==254;
                    else if(b>=15&&b<=80)HoldMs=b*10;
                }
            }
        }catch(IOException){}catch(ObjectDisposedException){}
    }
    public bool Connected { get {return output!=null;} }
    /**
     * Start the local writer outside the mouse loop.
     * @param name Per-user endpoint, overridden only by isolated tests.
     * @returns Constructed writer.
     */
    public WheelPipe(string name){
        new Thread(()=>Run(name)){IsBackground=true,Name="WheelPipe"}.Start();
    }
    /**
     * Only enqueue gesture edges, never pointer movement or keyboard data.
     * @param kind Begin, release or cancel.
     * @param x Physical screen coordinate.
     * @param y Physical screen coordinate.
     * @param owner Foreground window at press time.
     * @returns Nothing.
     */
    public void Send(string kind,int x,int y,IntPtr owner){
        var sink=output;
        if(sink!=null)sink.TryAdd(kind+" "+x+" "+y+" "+owner.ToInt64()+" "+DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
    }
    /**
     * Reconnect without replaying actions after a launcher restart.
     * @param name Local endpoint.
     * @returns Nothing.
     */
    void Run(string name){
        while(!stopped){
            try{
                var acl=new PipeSecurity();
                using(var identity=WindowsIdentity.GetCurrent())
                    acl.AddAccessRule(new PipeAccessRule(identity.User,PipeAccessRights.FullControl,AccessControlType.Allow));
                acl.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid,null),PipeAccessRights.FullControl,AccessControlType.Deny));
                using(var stream=new NamedPipeServerStream(name,PipeDirection.InOut,1,PipeTransmissionMode.Byte,PipeOptions.Asynchronous,512,512,acl)){
                    lock(gate){if(stopped)return;server=stream;}
                    stream.WaitForConnection();
                    var settings=ReadSettings(stream);
                    var queue=new BlockingCollection<string>(16);
                    using(var writer=new StreamWriter(stream,new System.Text.UTF8Encoding(false))){
                        writer.AutoFlush=true;writer.NewLine="\n";output=queue;
                        while(!stopped&&!settings.IsCompleted){
                            string line;
                            writer.WriteLine(queue.TryTake(out line,1000)?line:"ping");
                        }
                    }
                }
            }catch(Exception){if(!stopped)Thread.Sleep(250);}
            finally{output=null;Retained=false;lock(gate){server=null;}}
        }
    }
    /**
     * Interrupt outstanding connection waits during shutdown.
     * @returns Nothing.
     */
    public void Dispose(){lock(gate){stopped=true;if(server!=null)server.Dispose();}}
}
