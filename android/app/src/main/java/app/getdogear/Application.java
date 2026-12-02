/*
 * Copyright 2020 Google Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
  * SPDX-FileCopyrightText: 2020 Google Inc.
 *
 * SPDX-License-Identifier: Apache-2.0
*/
package app.getdogear;

import java.io.File;
import java.io.FileOutputStream;
import java.io.PrintWriter;
import java.io.StringWriter;

/** App entry. Build 16 (Ship-Evidence Standard): installs the
 *  crash-capture handler before anything else runs. When an
 *  uncaught exception is about to kill the process, the handler
 *  first writes the app's own failure record — timestamp, thread,
 *  stack trace — to filesDir/dogear-crash-record.txt, and only
 *  then hands over to the previous default handler, so the
 *  process dies exactly as it would have. The record carries the
 *  failure's technical facts only (no user data); the page reads
 *  it on the next launch through the bridge
 *  (DogEarJsBridge.getCrashRecord) into the diagnostics bundle. */
public class Application extends android.app.Application {

  public static final String CRASH_RECORD_FILE = "dogear-crash-record.txt";

  @Override
  public void onCreate() {
      super.onCreate();
      final Thread.UncaughtExceptionHandler previous =
          Thread.getDefaultUncaughtExceptionHandler();
      final File recordFile = new File(getFilesDir(), CRASH_RECORD_FILE);
      Thread.setDefaultUncaughtExceptionHandler(
          new Thread.UncaughtExceptionHandler() {
            @Override
            public void uncaughtException(Thread thread, Throwable error) {
              try {
                StringWriter sw = new StringWriter();
                PrintWriter pw = new PrintWriter(sw);
                pw.println("t=" + System.currentTimeMillis());
                pw.println("thread=" + thread.getName());
                error.printStackTrace(pw);
                pw.flush();
                FileOutputStream out = new FileOutputStream(recordFile, false);
                try {
                  out.write(sw.toString().getBytes("UTF-8"));
                  out.flush();
                } finally {
                  out.close();
                }
              } catch (Throwable ignored) {
                // The record is best-effort; the death is not.
              }
              if (previous != null) {
                previous.uncaughtException(thread, error);
              }
            }
          });
  }
}
