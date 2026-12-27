using System;

/**
 * Separate console entry point: never starts the installed application's message loop.
 */
static class HelperSelfTest {
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    // No hooks or user input. Send through a private instance of the production transport.
    static int Fixture(int x,int y){
        var owner=new IntPtr(33);
        var filter=new MiddleButtonInput.Filter();
        filter.Route(0,0x207,false,false,owner,0);
        if(!filter.StartWheel(310,false,owner,true))throw new Exception("No hold");
        var key="ZTools.Fixture."+Guid.NewGuid().ToString("N");
        using(var pipe=new WheelPipe(key))
        using(var client=new System.IO.Pipes.NamedPipeClientStream(".",key,System.IO.Pipes.PipeDirection.InOut)){
            client.Connect(2000);
            if(!System.Threading.SpinWait.SpinUntil(()=>pipe.Connected,1000))throw new Exception("Disconnected");
            pipe.Send("begin",x,y,owner);
            if(!filter.Route(0,0x208,false,false,owner,350).WheelRelease)throw new Exception("No release");
            pipe.Send("end",x,y,owner);
            pipe.Send("cancel",0,0,owner);
            Console.WriteLine(GetSystemMetrics(0));
            using(var reader=new System.IO.StreamReader(client)){
                for(int i=0;i<3;){
                    var line=reader.ReadLine();
                    if(line==null)throw new Exception("Incomplete fixture");
                    if(line!="ping"){Console.WriteLine(line);i++;}
                }
            }
        }
        return 0;
    }
    /**
     * Reports pure state-machine checks to stdout; all files are managed by build.ps1.
     * @returns Zero on success, one on an assertion failure.
     */
    static int Main(string[] args) {
        try {
            if(args.Length==3 && args[0]=="--fixture"){
                if(MiddleButtonInput.UseMonitorPixels()==IntPtr.Zero)throw new Exception("No monitor DPI context");
                return Fixture(int.Parse(args[1]),int.Parse(args[2]));
            }
            Console.WriteLine(HoldCopyPaste.Tests());
            // Exercise the real ACL and PID checks using only this isolated console process.
            var session=new SearchClickSession();
            int pid=System.Diagnostics.Process.GetCurrentProcess().Id;
            var window=new IntPtr(1);
            var panel=new IntPtr(2);
            session.Open(0,window,(uint)pid);
            using(var client=new System.IO.Pipes.NamedPipeClientStream(".","ZTools.SearchVoice."+pid,System.IO.Pipes.PipeDirection.InOut)){
                client.Connect(1000);
                if(!System.Threading.SpinWait.SpinUntil(()=>session.NeedsCheck,1000) ||
                   !session.Poll(50,window,panel) || session.Poll(60,window,panel))
                    throw new Exception("Expected one click for the local owner.");
                session.Poll(80,window,IntPtr.Zero);
                if(client.ReadByte()!=-1)throw new Exception("Expected close without a payload.");
            }
            session.Open(100,window,(uint)pid);
            session.Close();
            var key="ZTools.TestWheel."+pid;
            using(var wheel=new WheelPipe(key))
            using(var client=new System.IO.Pipes.NamedPipeClientStream(".",key,System.IO.Pipes.PipeDirection.InOut)){
                client.Connect(2000);
                if(!System.Threading.SpinWait.SpinUntil(()=>wheel.Connected,1000))throw new Exception("No wheel session");
                var packet=System.Text.Encoding.UTF8.GetBytes("\0?450,0,1,0,Win+Ctrl+B|Game.exe\n");
                client.Write(packet,0,packet.Length);client.WriteByte(252);client.Flush();
                if(!System.Threading.SpinWait.SpinUntil(()=>wheel.Visible&&WheelPipe.CopyMs==450&&WheelPipe.VoiceKeys[2]==66&&!wheel.TapVoice&&wheel.Excluded.Length==1,1000))throw new Exception("Missing settings");
                client.WriteByte(253);
                client.WriteByte(254);client.Flush();
                if(!System.Threading.SpinWait.SpinUntil(()=>wheel.Retained,1000))throw new Exception("Retained state missing");
                client.WriteByte(255);client.Flush();
                if(!System.Threading.SpinWait.SpinUntil(()=>!wheel.Retained,1000))throw new Exception("Retained state not cleared");
                client.WriteByte(72);client.Flush();
                if(!System.Threading.SpinWait.SpinUntil(()=>wheel.HoldMs==720,1000))throw new Exception("Missing wheel delay");
                client.WriteByte(1);client.WriteByte(81);client.WriteByte(15);client.Flush();
                if(!System.Threading.SpinWait.SpinUntil(()=>wheel.HoldMs==150,1000))throw new Exception("Delay update failed");
                wheel.Send("begin",-70,60,window);wheel.Send("end",30,60,window);
                using(var reader=new System.IO.StreamReader(client))
                    if(!reader.ReadLine().StartsWith("begin -70 60 1 ")||!reader.ReadLine().StartsWith("end 30 60 1 "))throw new Exception("Invalid wheel events");
            }
            Console.WriteLine("PASS: local one-shot pipe and cancellation, wheel transport.");
            return 0;
        } catch (Exception error) {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
    }
}
