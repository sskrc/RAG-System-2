import {
  Unit_instance104q5opgivhr8 as Unit_instance,
  protoOf180f3jzyo7rfj as protoOf,
  THROW_CCE2g6jy02ryeudk as THROW_CCE,
  Continuation1aa2oekvx7jm7 as Continuation,
  initMetadataForClassbxx6q50dy2s7 as initMetadataForClass,
  VOID7hggqo3abtya as VOID,
  EmptyCoroutineContext_getInstance2bxophqwsfm9n as EmptyCoroutineContext_getInstance,
  createCoroutineUnintercepted3gya308dmbbtg as createCoroutineUnintercepted,
  isInterface3d6p8outrmvmk as isInterface,
  toString1pkumu07cwy4m as toString,
  IllegalStateException_init_$Create$3ib9qa3pip8n4 as IllegalStateException_init_$Create$,
  toString30pk9tzaqopn as toString_0,
  get_COROUTINE_SUSPENDED3ujt3p13qm4iy as get_COROUTINE_SUSPENDED,
  initMetadataForObject1cxne3s9w65el as initMetadataForObject,
  initMetadataForInterface1egvbzx539z91 as initMetadataForInterface,
  hashCodeq5arwsb9dgti as hashCode,
  equals2au1ep9vhcato as equals,
  CancellationException_init_$Create$tastk7hwpe6q as CancellationException_init_$Create$,
  Result__exceptionOrNull_impl_p6xea9boty10p2dkn4 as Result__exceptionOrNull_impl_p6xea9,
  _Result___get_value__impl__bjfvqgo6z1uu11rodr as _Result___get_value__impl__bjfvqg,
  AbstractCoroutineContextKey9xr9r6wlj5bm as AbstractCoroutineContextKey,
  Key_instance2d3ch37kcwr5h as Key_instance,
  AbstractCoroutineContextElement2rpehg0hv5szw as AbstractCoroutineContextElement,
  getxe4seun860fg as get,
  minusKey2uxs00uz5ceqp as minusKey,
  ContinuationInterceptor2624y0vaqwxwf as ContinuationInterceptor,
  RuntimeException_init_$Create$2bna3ujtv2xfg as RuntimeException_init_$Create$,
  Enum3alwj03lh1n41 as Enum,
  startCoroutine327fwvtqvedik as startCoroutine,
  noWhenBranchMatchedException2a6r7ubxgky5j as noWhenBranchMatchedException,
  Long2qws0ah9gnpki as Long,
  RuntimeException1r3t0zl97011n as RuntimeException,
  RuntimeException_init_$Init$pie20kq3b0k5 as RuntimeException_init_$Init$,
  captureStack1fzi4aczwc4hg as captureStack,
  Error3ofk6owajcepa as Error_0,
  Error_init_$Init$1mferl5sasanp as Error_init_$Init$,
  Element2gr7ezmxqaln7 as Element,
  StringBuilder_init_$Create$2mwec1027v00x as StringBuilder_init_$Create$,
  throwUninitializedPropertyAccessExceptionyynx7gkm73wd as throwUninitializedPropertyAccessException,
  ArrayList_init_$Create$1s1wkrw82c0iw as ArrayList_init_$Create$,
  CancellationException3b36o9qz53rgr as CancellationException,
  ArrayList3it5z8td81qkl as ArrayList,
  IllegalStateException_init_$Create$3oc7yxbr91okv as IllegalStateException_init_$Create$_0,
  plusolev77jfy5r9 as plus,
  get6d5x931vk0s as get_0,
  fold36i9psb7d5v48 as fold,
  minusKeyyqanvso9aovh as minusKey_0,
  anyToString3ho3k49fc56mj as anyToString,
  UnsupportedOperationException2tkumpmhredt3 as UnsupportedOperationException,
  UnsupportedOperationException_init_$Create$1j11kynu3hen2 as UnsupportedOperationException_init_$Create$,
  arrayCopytctsywo3h7gj as arrayCopy,
  Companion_instance3fplhgf4ipvld as Companion_instance,
  createFailure8paxfkfa5dc7 as createFailure,
  _Result___init__impl__xyqfz81wclroc5pw7j2 as _Result___init__impl__xyqfz8,
  IllegalArgumentException_init_$Create$310sysrobvll9 as IllegalArgumentException_init_$Create$,
  ensureNotNull1e947j3ixpazm as ensureNotNull,
  intercepted2ogpsikxxj4u0 as intercepted,
  startCoroutineUninterceptedOrReturnNonGeneratorVersionyfrrvzbtl8bf as startCoroutineUninterceptedOrReturnNonGeneratorVersion,
  getKClassFromExpression3vpejubogshaw as getKClassFromExpression,
  CancellationException_init_$Init$2ahklm0bmfmy1 as CancellationException_init_$Init$,
  getStringHashCode26igk1bx568vk as getStringHashCode,
  HashSet_init_$Create$7yrdg7emowlg as HashSet_init_$Create$,
} from './kotlin-kotlin-stdlib.mjs';
import {
  atomic$int$11d5swdyn6j0pu as atomic$int$1,
  atomic$ref$130aurmcwdfdf1 as atomic$ref$1,
  atomic$boolean$1iggki4z65a2h as atomic$boolean$1,
} from './88b0986a7186d029-atomicfu-js-ir.mjs';
//region block: imports
var imul = Math.imul;
//endregion
//region block: pre-declaration
function invokeOnCompletion$default(onCancelling, invokeImmediately, handler, $super) {
  onCancelling = onCancelling === VOID ? false : onCancelling;
  invokeImmediately = invokeImmediately === VOID ? true : invokeImmediately;
  return $super === VOID ? this.m1j(onCancelling, invokeImmediately, handler) : $super.m1j.call(this, onCancelling, invokeImmediately, handler);
}
initMetadataForInterface(Job, 'Job', VOID, VOID, [Element], [0]);
initMetadataForInterface(ParentJob, 'ParentJob', VOID, VOID, [Job], [0]);
initMetadataForClass(JobSupport, 'JobSupport', VOID, VOID, [Job, ParentJob], [0]);
initMetadataForInterface(CoroutineScope, 'CoroutineScope');
initMetadataForClass(AbstractCoroutine, 'AbstractCoroutine', VOID, JobSupport, [JobSupport, Job, Continuation, CoroutineScope], [0]);
initMetadataForClass(DeferredCoroutine, 'DeferredCoroutine', VOID, AbstractCoroutine, [AbstractCoroutine, Job], [0]);
initMetadataForClass(LazyDeferredCoroutine, 'LazyDeferredCoroutine', VOID, DeferredCoroutine, VOID, [0]);
initMetadataForClass(SchedulerTask, 'SchedulerTask');
initMetadataForClass(DispatchedTask, 'DispatchedTask', VOID, SchedulerTask);
initMetadataForClass(CancellableContinuationImpl, 'CancellableContinuationImpl', VOID, DispatchedTask, [DispatchedTask, Continuation]);
initMetadataForClass(CancelHandlerBase, 'CancelHandlerBase');
initMetadataForInterface(NotCompleted, 'NotCompleted');
initMetadataForClass(CancelHandler, 'CancelHandler', VOID, CancelHandlerBase, [CancelHandlerBase, NotCompleted]);
initMetadataForObject(Active, 'Active', VOID, VOID, [NotCompleted]);
initMetadataForClass(CompletedContinuation, 'CompletedContinuation');
initMetadataForClass(BeforeResumeCancelHandler, 'BeforeResumeCancelHandler', VOID, CancelHandler);
initMetadataForClass(CompletedExceptionally, 'CompletedExceptionally');
initMetadataForClass(CancelledContinuation, 'CancelledContinuation', VOID, CompletedExceptionally);
initMetadataForClass(CompletedWithCancellation, 'CompletedWithCancellation');
initMetadataForObject(Key, 'Key', VOID, AbstractCoroutineContextKey);
initMetadataForClass(CoroutineDispatcher, 'CoroutineDispatcher', VOID, AbstractCoroutineContextElement, [AbstractCoroutineContextElement, ContinuationInterceptor]);
initMetadataForObject(Key_0, 'Key');
initMetadataForObject(GlobalScope, 'GlobalScope', VOID, VOID, [CoroutineScope]);
initMetadataForClass(CoroutineStart, 'CoroutineStart', VOID, Enum);
initMetadataForClass(EventLoop, 'EventLoop', VOID, CoroutineDispatcher);
initMetadataForObject(ThreadLocalEventLoop, 'ThreadLocalEventLoop');
initMetadataForClass(CompletionHandlerException, 'CompletionHandlerException', VOID, RuntimeException);
initMetadataForClass(CoroutinesInternalError, 'CoroutinesInternalError', VOID, Error_0);
initMetadataForObject(Key_1, 'Key');
initMetadataForInterface(ChildHandle, 'ChildHandle');
initMetadataForObject(NonDisposableHandle, 'NonDisposableHandle', VOID, VOID, [ChildHandle]);
initMetadataForInterface(Incomplete, 'Incomplete');
initMetadataForClass(Empty, 'Empty', VOID, VOID, [Incomplete]);
initMetadataForClass(LinkedListNode, 'LinkedListNode', LinkedListNode);
initMetadataForClass(LinkedListHead, 'LinkedListHead', LinkedListHead, LinkedListNode);
initMetadataForClass(NodeList, 'NodeList', NodeList, LinkedListHead, [LinkedListHead, Incomplete]);
initMetadataForClass(CompletionHandlerBase, 'CompletionHandlerBase', VOID, LinkedListNode);
initMetadataForClass(JobNode, 'JobNode', VOID, CompletionHandlerBase, [CompletionHandlerBase, Incomplete]);
initMetadataForClass(Finishing, 'Finishing', VOID, VOID, [Incomplete]);
initMetadataForClass(ChildCompletion, 'ChildCompletion', VOID, JobNode);
initMetadataForClass(JobCancellingNode, 'JobCancellingNode', VOID, JobNode);
initMetadataForClass(InactiveNodeList, 'InactiveNodeList', VOID, VOID, [Incomplete]);
initMetadataForClass(ChildHandleNode, 'ChildHandleNode', VOID, JobCancellingNode, [JobCancellingNode, ChildHandle]);
initMetadataForClass(InvokeOnCancelling, 'InvokeOnCancelling', VOID, JobCancellingNode);
initMetadataForClass(InvokeOnCompletion, 'InvokeOnCompletion', VOID, JobNode);
initMetadataForClass(IncompleteStateBox, 'IncompleteStateBox');
initMetadataForClass(ChildContinuation, 'ChildContinuation', VOID, JobCancellingNode);
initMetadataForClass(MainCoroutineDispatcher, 'MainCoroutineDispatcher', VOID, CoroutineDispatcher);
initMetadataForClass(TimeoutCancellationException, 'TimeoutCancellationException', VOID, CancellationException);
initMetadataForObject(Unconfined, 'Unconfined', VOID, CoroutineDispatcher);
initMetadataForObject(Key_2, 'Key');
initMetadataForClass(ArrayQueue, 'ArrayQueue', ArrayQueue);
initMetadataForClass(OpDescriptor, 'OpDescriptor');
initMetadataForClass(DispatchedContinuation, 'DispatchedContinuation', VOID, DispatchedTask, [DispatchedTask, Continuation]);
initMetadataForClass(Symbol, 'Symbol');
initMetadataForObject(Dispatchers, 'Dispatchers');
initMetadataForClass(JsMainDispatcher, 'JsMainDispatcher', VOID, MainCoroutineDispatcher);
initMetadataForClass(UnconfinedEventLoop, 'UnconfinedEventLoop', UnconfinedEventLoop, EventLoop);
initMetadataForClass(JobCancellationException, 'JobCancellationException', VOID, CancellationException);
initMetadataForClass(SetTimeoutBasedDispatcher, 'SetTimeoutBasedDispatcher', VOID, CoroutineDispatcher, VOID, [1]);
initMetadataForObject(NodeDispatcher, 'NodeDispatcher', VOID, SetTimeoutBasedDispatcher, VOID, [1]);
initMetadataForObject(SetTimeoutDispatcher, 'SetTimeoutDispatcher', VOID, SetTimeoutBasedDispatcher, VOID, [1]);
initMetadataForClass(MessageQueue, 'MessageQueue', VOID, ArrayQueue);
initMetadataForClass(ScheduledMessageQueue, 'ScheduledMessageQueue', VOID, MessageQueue);
initMetadataForClass(WindowDispatcher, 'WindowDispatcher', VOID, CoroutineDispatcher, VOID, [1]);
initMetadataForClass(WindowMessageQueue, 'WindowMessageQueue', VOID, MessageQueue);
initMetadataForClass(CommonThreadLocal, 'CommonThreadLocal', CommonThreadLocal);
//endregion
function AbstractCoroutine(parentContext, initParentJob, active) {
  JobSupport.call(this, active);
  if (initParentJob) {
    this.g1i(parentContext.fa(Key_instance_2));
  }
  this.j1i_1 = parentContext.gj(this);
}
protoOf(AbstractCoroutine).t2 = function () {
  return this.j1i_1;
};
protoOf(AbstractCoroutine).k1i = function () {
  return this.j1i_1;
};
protoOf(AbstractCoroutine).l1i = function () {
  return protoOf(JobSupport).l1i.call(this);
};
protoOf(AbstractCoroutine).m1i = function (value) {
};
protoOf(AbstractCoroutine).n1i = function (cause, handled) {
};
protoOf(AbstractCoroutine).o1i = function () {
  return get_classSimpleName(this) + ' was cancelled';
};
protoOf(AbstractCoroutine).p1i = function (state) {
  if (state instanceof CompletedExceptionally) {
    this.n1i(state.q1i_1, state.s1i());
  } else {
    this.m1i((state == null ? true : !(state == null)) ? state : THROW_CCE());
  }
};
protoOf(AbstractCoroutine).ea = function (result) {
  var state = this.t1i(toState_0(result));
  if (state === get_COMPLETING_WAITING_CHILDREN())
    return Unit_instance;
  this.u1i(state);
};
protoOf(AbstractCoroutine).u1i = function (state) {
  return this.v1i(state);
};
protoOf(AbstractCoroutine).w1i = function (exception) {
  handleCoroutineException(this.j1i_1, exception);
};
protoOf(AbstractCoroutine).x1i = function () {
  var tmp0_elvis_lhs = get_coroutineName(this.j1i_1);
  var tmp;
  if (tmp0_elvis_lhs == null) {
    return protoOf(JobSupport).x1i.call(this);
  } else {
    tmp = tmp0_elvis_lhs;
  }
  var coroutineName = tmp;
  return '"' + coroutineName + '":' + protoOf(JobSupport).x1i.call(this);
};
protoOf(AbstractCoroutine).y1i = function (start, receiver, block) {
  start.b1j(block, receiver, this);
};
function async(_this__u8e3s4, context, start, block) {
  context = context === VOID ? EmptyCoroutineContext_getInstance() : context;
  start = start === VOID ? CoroutineStart_DEFAULT_getInstance() : start;
  var newContext = newCoroutineContext(_this__u8e3s4, context);
  var coroutine = start.c1k() ? new LazyDeferredCoroutine(newContext, block) : new DeferredCoroutine(newContext, true);
  coroutine.y1i(start, coroutine, block);
  return coroutine;
}
function DeferredCoroutine(parentContext, active) {
  AbstractCoroutine.call(this, parentContext, true, active);
}
protoOf(DeferredCoroutine).g1k = function () {
  var tmp = this.b1k();
  return (tmp == null ? true : !(tmp == null)) ? tmp : THROW_CCE();
};
function LazyDeferredCoroutine(parentContext, block) {
  DeferredCoroutine.call(this, parentContext, false);
  this.k1k_1 = createCoroutineUnintercepted(block, this, this);
}
protoOf(LazyDeferredCoroutine).h1j = function () {
  startCoroutineCancellable_0(this.k1k_1, this);
};
function _get_stateDebugRepresentation__bf18u4($this) {
  var tmp0_subject = $this.e1j();
  var tmp;
  if (!(tmp0_subject == null) ? isInterface(tmp0_subject, NotCompleted) : false) {
    tmp = 'Active';
  } else {
    if (tmp0_subject instanceof CancelledContinuation) {
      tmp = 'Cancelled';
    } else {
      tmp = 'Completed';
    }
  }
  return tmp;
}
function isReusable($this) {
  var tmp;
  if (get_isReusableMode($this.y1k_1)) {
    var tmp_0 = $this.m1k_1;
    tmp = (tmp_0 instanceof DispatchedContinuation ? tmp_0 : THROW_CCE()).x1k();
  } else {
    tmp = false;
  }
  return tmp;
}
function cancelLater($this, cause) {
  if (!isReusable($this))
    return false;
  var tmp = $this.m1k_1;
  var dispatched = tmp instanceof DispatchedContinuation ? tmp : THROW_CCE();
  return dispatched.z1k(cause);
}
function trySuspend($this) {
  // Inline function 'kotlinx.atomicfu.loop' call
  var this_0 = $this.o1k_1;
  while (true) {
    switch (this_0.kotlinx$atomicfu$value) {
      case 0:
        if ($this.o1k_1.atomicfu$compareAndSet(0, 1))
          return true;
        break;
      case 2:
        return false;
      default:
        // Inline function 'kotlin.error' call

        var message = 'Already suspended';
        throw IllegalStateException_init_$Create$(toString(message));
    }
  }
}
function tryResume($this) {
  // Inline function 'kotlinx.atomicfu.loop' call
  var this_0 = $this.o1k_1;
  while (true) {
    switch (this_0.kotlinx$atomicfu$value) {
      case 0:
        if ($this.o1k_1.atomicfu$compareAndSet(0, 2))
          return true;
        break;
      case 1:
        return false;
      default:
        // Inline function 'kotlin.error' call

        var message = 'Already resumed';
        throw IllegalStateException_init_$Create$(toString(message));
    }
  }
}
function installParentHandle($this) {
  var tmp0_elvis_lhs = $this.t2().fa(Key_instance_2);
  var tmp;
  if (tmp0_elvis_lhs == null) {
    return null;
  } else {
    tmp = tmp0_elvis_lhs;
  }
  var parent = tmp;
  // Inline function 'kotlinx.coroutines.asHandler' call
  // Inline function 'kotlin.js.asDynamic' call
  var tmp$ret$1 = new ChildContinuation($this);
  var handle = parent.n1j(true, VOID, tmp$ret$1);
  $this.q1k_1 = handle;
  return handle;
}
function releaseClaimedReusableContinuation($this) {
  var tmp = $this.m1k_1;
  var tmp0_safe_receiver = tmp instanceof DispatchedContinuation ? tmp : null;
  var tmp1_elvis_lhs = tmp0_safe_receiver == null ? null : tmp0_safe_receiver.a1l($this);
  var tmp_0;
  if (tmp1_elvis_lhs == null) {
    return Unit_instance;
  } else {
    tmp_0 = tmp1_elvis_lhs;
  }
  var cancellationCause = tmp_0;
  $this.b1l();
  $this.c1l(cancellationCause);
}
function dispatchResume($this, mode) {
  if (tryResume($this))
    return Unit_instance;
  dispatch($this, mode);
}
function resumedState($this, state, proposedUpdate, resumeMode, onCancellation, idempotent) {
  var tmp;
  if (proposedUpdate instanceof CompletedExceptionally) {
    // Inline function 'kotlinx.coroutines.assert' call
    // Inline function 'kotlinx.coroutines.assert' call
    tmp = proposedUpdate;
  } else {
    if (!get_isCancellableMode(resumeMode) && idempotent == null) {
      tmp = proposedUpdate;
    } else {
      var tmp_0;
      var tmp_1;
      if (!(onCancellation == null)) {
        tmp_1 = true;
      } else {
        var tmp_2;
        if (state instanceof CancelHandler) {
          tmp_2 = !(state instanceof BeforeResumeCancelHandler);
        } else {
          tmp_2 = false;
        }
        tmp_1 = tmp_2;
      }
      if (tmp_1) {
        tmp_0 = true;
      } else {
        tmp_0 = !(idempotent == null);
      }
      if (tmp_0) {
        tmp = new CompletedContinuation(proposedUpdate, state instanceof CancelHandler ? state : null, onCancellation, idempotent);
      } else {
        tmp = proposedUpdate;
      }
    }
  }
  return tmp;
}
function resumeImpl($this, proposedUpdate, resumeMode, onCancellation) {
  // Inline function 'kotlinx.atomicfu.loop' call
  var this_0 = $this.p1k_1;
  while (true) {
    var tmp1 = this_0.kotlinx$atomicfu$value;
    $l$block: {
      if (!(tmp1 == null) ? isInterface(tmp1, NotCompleted) : false) {
        var update = resumedState($this, tmp1, proposedUpdate, resumeMode, onCancellation, null);
        if (!$this.p1k_1.atomicfu$compareAndSet(tmp1, update)) {
          break $l$block;
        }
        detachChildIfNonResuable($this);
        dispatchResume($this, resumeMode);
        return Unit_instance;
      } else {
        if (tmp1 instanceof CancelledContinuation) {
          if (tmp1.h1l()) {
            if (onCancellation == null)
              null;
            else {
              // Inline function 'kotlin.let' call
              $this.d1l(onCancellation, tmp1.q1i_1);
            }
            return Unit_instance;
          }
        }
      }
      alreadyResumedError($this, proposedUpdate);
    }
  }
}
function resumeImpl$default($this, proposedUpdate, resumeMode, onCancellation, $super) {
  onCancellation = onCancellation === VOID ? null : onCancellation;
  return resumeImpl($this, proposedUpdate, resumeMode, onCancellation);
}
function alreadyResumedError($this, proposedUpdate) {
  // Inline function 'kotlin.error' call
  var message = 'Already resumed, but proposed with update ' + toString_0(proposedUpdate);
  throw IllegalStateException_init_$Create$(toString(message));
}
function detachChildIfNonResuable($this) {
  if (!isReusable($this)) {
    $this.b1l();
  }
}
function CancellableContinuationImpl(delegate, resumeMode) {
  DispatchedTask.call(this, resumeMode);
  this.m1k_1 = delegate;
  // Inline function 'kotlinx.coroutines.assert' call
  this.n1k_1 = this.m1k_1.t2();
  this.o1k_1 = atomic$int$1(0);
  this.p1k_1 = atomic$ref$1(Active_instance);
  this.q1k_1 = null;
}
protoOf(CancellableContinuationImpl).i1l = function () {
  return this.m1k_1;
};
protoOf(CancellableContinuationImpl).t2 = function () {
  return this.n1k_1;
};
protoOf(CancellableContinuationImpl).e1j = function () {
  return this.p1k_1.kotlinx$atomicfu$value;
};
protoOf(CancellableContinuationImpl).f1j = function () {
  var tmp = this.e1j();
  return !(!(tmp == null) ? isInterface(tmp, NotCompleted) : false);
};
protoOf(CancellableContinuationImpl).j1l = function () {
  var tmp0_elvis_lhs = installParentHandle(this);
  var tmp;
  if (tmp0_elvis_lhs == null) {
    return Unit_instance;
  } else {
    tmp = tmp0_elvis_lhs;
  }
  var handle = tmp;
  if (this.f1j()) {
    handle.k1l();
    this.q1k_1 = NonDisposableHandle_instance;
  }
};
protoOf(CancellableContinuationImpl).l1l = function () {
  return this.e1j();
};
protoOf(CancellableContinuationImpl).m1l = function (takenState, cause) {
  var this_0 = this.p1k_1;
  while (true) {
    var state = this_0.kotlinx$atomicfu$value;
    if (!(state == null) ? isInterface(state, NotCompleted) : false) {
      // Inline function 'kotlin.error' call
      var message = 'Not completed';
      throw IllegalStateException_init_$Create$(toString(message));
    } else {
      if (state instanceof CompletedExceptionally)
        return Unit_instance;
      else {
        if (state instanceof CompletedContinuation) {
          // Inline function 'kotlin.check' call
          if (!!state.s1l()) {
            var message_0 = 'Must be called at most once';
            throw IllegalStateException_init_$Create$(toString(message_0));
          }
          var update = state.t1l(VOID, VOID, VOID, VOID, cause);
          if (this.p1k_1.atomicfu$compareAndSet(state, update)) {
            state.u1l(this, cause);
            return Unit_instance;
          }
        } else {
          if (this.p1k_1.atomicfu$compareAndSet(state, new CompletedContinuation(state, VOID, VOID, VOID, cause))) {
            return Unit_instance;
          }
        }
      }
    }
  }
  return Unit_instance;
};
protoOf(CancellableContinuationImpl).c1l = function (cause) {
  // Inline function 'kotlinx.atomicfu.loop' call
  var this_0 = this.p1k_1;
  while (true) {
    var tmp1 = this_0.kotlinx$atomicfu$value;
    $l$block: {
      if (!(!(tmp1 == null) ? isInterface(tmp1, NotCompleted) : false))
        return false;
      var update = new CancelledContinuation(this, cause, tmp1 instanceof CancelHandler);
      if (!this.p1k_1.atomicfu$compareAndSet(tmp1, update)) {
        break $l$block;
      }
      var tmp0_safe_receiver = tmp1 instanceof CancelHandler ? tmp1 : null;
      if (tmp0_safe_receiver == null)
        null;
      else {
        // Inline function 'kotlin.let' call
        this.v1l(tmp0_safe_receiver, cause);
      }
      detachChildIfNonResuable(this);
      dispatchResume(this, this.y1k_1);
      return true;
    }
  }
};
protoOf(CancellableContinuationImpl).w1l = function (cause) {
  if (cancelLater(this, cause))
    return Unit_instance;
  this.c1l(cause);
  detachChildIfNonResuable(this);
};
protoOf(CancellableContinuationImpl).v1l = function (handler, cause) {
  // Inline function 'kotlinx.coroutines.CancellableContinuationImpl.callCancelHandlerSafely' call
  try {
    handler.invoke(cause);
  } catch ($p) {
    if ($p instanceof Error) {
      var ex = $p;
      handleCoroutineException(this.t2(), new CompletionHandlerException('Exception in invokeOnCancellation handler for ' + this.toString(), ex));
    } else {
      throw $p;
    }
  }
  return Unit_instance;
};
protoOf(CancellableContinuationImpl).d1l = function (onCancellation, cause) {
  try {
    onCancellation(cause);
  } catch ($p) {
    if ($p instanceof Error) {
      var ex = $p;
      handleCoroutineException(this.t2(), new CompletionHandlerException('Exception in resume onCancellation handler for ' + this.toString(), ex));
    } else {
      throw $p;
    }
  }
};
protoOf(CancellableContinuationImpl).x1l = function (parent) {
  return parent.i1j();
};
protoOf(CancellableContinuationImpl).y1l = function () {
  var isReusable_0 = isReusable(this);
  if (trySuspend(this)) {
    if (this.q1k_1 == null) {
      installParentHandle(this);
    }
    if (isReusable_0) {
      releaseClaimedReusableContinuation(this);
    }
    return get_COROUTINE_SUSPENDED();
  }
  if (isReusable_0) {
    releaseClaimedReusableContinuation(this);
  }
  var state = this.e1j();
  if (state instanceof CompletedExceptionally)
    throw recoverStackTrace(state.q1i_1, this);
  if (get_isCancellableMode(this.y1k_1)) {
    var job = this.t2().fa(Key_instance_2);
    if (!(job == null) && !job.l1i()) {
      var cause = job.i1j();
      this.m1l(state, cause);
      throw recoverStackTrace(cause, this);
    }
  }
  return this.z1l(state);
};
protoOf(CancellableContinuationImpl).ea = function (result) {
  return resumeImpl$default(this, toState(result, this), this.y1k_1);
};
protoOf(CancellableContinuationImpl).b1l = function () {
  var tmp0_elvis_lhs = this.q1k_1;
  var tmp;
  if (tmp0_elvis_lhs == null) {
    return Unit_instance;
  } else {
    tmp = tmp0_elvis_lhs;
  }
  var handle = tmp;
  handle.k1l();
  this.q1k_1 = NonDisposableHandle_instance;
};
protoOf(CancellableContinuationImpl).z1l = function (state) {
  var tmp;
  if (state instanceof CompletedContinuation) {
    var tmp_0 = state.n1l_1;
    tmp = (tmp_0 == null ? true : !(tmp_0 == null)) ? tmp_0 : THROW_CCE();
  } else {
    tmp = (state == null ? true : !(state == null)) ? state : THROW_CCE();
  }
  return tmp;
};
protoOf(CancellableContinuationImpl).a1m = function (state) {
  var tmp0_safe_receiver = protoOf(DispatchedTask).a1m.call(this, state);
  var tmp;
  if (tmp0_safe_receiver == null) {
    tmp = null;
  } else {
    // Inline function 'kotlin.let' call
    tmp = recoverStackTrace(tmp0_safe_receiver, this.m1k_1);
  }
  return tmp;
};
protoOf(CancellableContinuationImpl).toString = function () {
  return this.b1m() + '(' + toDebugString(this.m1k_1) + '){' + _get_stateDebugRepresentation__bf18u4(this) + '}@' + get_hexAddress(this);
};
protoOf(CancellableContinuationImpl).b1m = function () {
  return 'CancellableContinuation';
};
function CancelHandler() {
}
function Active() {
}
protoOf(Active).toString = function () {
  return 'Active';
};
var Active_instance;
function Active_getInstance() {
  return Active_instance;
}
function NotCompleted() {
}
function CompletedContinuation(result, cancelHandler, onCancellation, idempotentResume, cancelCause) {
  cancelHandler = cancelHandler === VOID ? null : cancelHandler;
  onCancellation = onCancellation === VOID ? null : onCancellation;
  idempotentResume = idempotentResume === VOID ? null : idempotentResume;
  cancelCause = cancelCause === VOID ? null : cancelCause;
  this.n1l_1 = result;
  this.o1l_1 = cancelHandler;
  this.p1l_1 = onCancellation;
  this.q1l_1 = idempotentResume;
  this.r1l_1 = cancelCause;
}
protoOf(CompletedContinuation).s1l = function () {
  return !(this.r1l_1 == null);
};
protoOf(CompletedContinuation).u1l = function (cont, cause) {
  var tmp0_safe_receiver = this.o1l_1;
  if (tmp0_safe_receiver == null)
    null;
  else {
    // Inline function 'kotlin.let' call
    cont.v1l(tmp0_safe_receiver, cause);
  }
  var tmp1_safe_receiver = this.p1l_1;
  if (tmp1_safe_receiver == null)
    null;
  else {
    // Inline function 'kotlin.let' call
    cont.d1l(tmp1_safe_receiver, cause);
  }
};
protoOf(CompletedContinuation).e1m = function (result, cancelHandler, onCancellation, idempotentResume, cancelCause) {
  return new CompletedContinuation(result, cancelHandler, onCancellation, idempotentResume, cancelCause);
};
protoOf(CompletedContinuation).t1l = function (result, cancelHandler, onCancellation, idempotentResume, cancelCause, $super) {
  result = result === VOID ? this.n1l_1 : result;
  cancelHandler = cancelHandler === VOID ? this.o1l_1 : cancelHandler;
  onCancellation = onCancellation === VOID ? this.p1l_1 : onCancellation;
  idempotentResume = idempotentResume === VOID ? this.q1l_1 : idempotentResume;
  cancelCause = cancelCause === VOID ? this.r1l_1 : cancelCause;
  return $super === VOID ? this.e1m(result, cancelHandler, onCancellation, idempotentResume, cancelCause) : $super.e1m.call(this, result, cancelHandler, onCancellation, idempotentResume, cancelCause);
};
protoOf(CompletedContinuation).toString = function () {
  return 'CompletedContinuation(result=' + toString_0(this.n1l_1) + ', cancelHandler=' + toString_0(this.o1l_1) + ', onCancellation=' + toString_0(this.p1l_1) + ', idempotentResume=' + toString_0(this.q1l_1) + ', cancelCause=' + toString_0(this.r1l_1) + ')';
};
protoOf(CompletedContinuation).hashCode = function () {
  var result = this.n1l_1 == null ? 0 : hashCode(this.n1l_1);
  result = imul(result, 31) + (this.o1l_1 == null ? 0 : hashCode(this.o1l_1)) | 0;
  result = imul(result, 31) + (this.p1l_1 == null ? 0 : hashCode(this.p1l_1)) | 0;
  result = imul(result, 31) + (this.q1l_1 == null ? 0 : hashCode(this.q1l_1)) | 0;
  result = imul(result, 31) + (this.r1l_1 == null ? 0 : hashCode(this.r1l_1)) | 0;
  return result;
};
protoOf(CompletedContinuation).equals = function (other) {
  if (this === other)
    return true;
  if (!(other instanceof CompletedContinuation))
    return false;
  var tmp0_other_with_cast = other instanceof CompletedContinuation ? other : THROW_CCE();
  if (!equals(this.n1l_1, tmp0_other_with_cast.n1l_1))
    return false;
  if (!equals(this.o1l_1, tmp0_other_with_cast.o1l_1))
    return false;
  if (!equals(this.p1l_1, tmp0_other_with_cast.p1l_1))
    return false;
  if (!equals(this.q1l_1, tmp0_other_with_cast.q1l_1))
    return false;
  if (!equals(this.r1l_1, tmp0_other_with_cast.r1l_1))
    return false;
  return true;
};
function BeforeResumeCancelHandler() {
}
function CompletedExceptionally(cause, handled) {
  handled = handled === VOID ? false : handled;
  this.q1i_1 = cause;
  this.r1i_1 = atomic$boolean$1(handled);
}
protoOf(CompletedExceptionally).s1i = function () {
  return this.r1i_1.kotlinx$atomicfu$value;
};
protoOf(CompletedExceptionally).f1m = function () {
  return this.r1i_1.atomicfu$compareAndSet(false, true);
};
protoOf(CompletedExceptionally).toString = function () {
  return get_classSimpleName(this) + '[' + this.q1i_1.toString() + ']';
};
function CancelledContinuation(continuation, cause, handled) {
  CompletedExceptionally.call(this, cause == null ? CancellationException_init_$Create$('Continuation ' + toString(continuation) + ' was cancelled normally') : cause, handled);
  this.g1l_1 = atomic$boolean$1(false);
}
protoOf(CancelledContinuation).h1l = function () {
  return this.g1l_1.atomicfu$compareAndSet(false, true);
};
function toState(_this__u8e3s4, caller) {
  // Inline function 'kotlin.fold' call
  var exception = Result__exceptionOrNull_impl_p6xea9(_this__u8e3s4);
  var tmp;
  if (exception == null) {
    var tmp_0 = _Result___get_value__impl__bjfvqg(_this__u8e3s4);
    tmp = (tmp_0 == null ? true : !(tmp_0 == null)) ? tmp_0 : THROW_CCE();
  } else {
    tmp = new CompletedExceptionally(recoverStackTrace(exception, caller));
  }
  return tmp;
}
function toState_0(_this__u8e3s4, onCancellation) {
  onCancellation = onCancellation === VOID ? null : onCancellation;
  // Inline function 'kotlin.fold' call
  var exception = Result__exceptionOrNull_impl_p6xea9(_this__u8e3s4);
  var tmp;
  if (exception == null) {
    var tmp_0 = _Result___get_value__impl__bjfvqg(_this__u8e3s4);
    var it = (tmp_0 == null ? true : !(tmp_0 == null)) ? tmp_0 : THROW_CCE();
    tmp = !(onCancellation == null) ? new CompletedWithCancellation(it, onCancellation) : it;
  } else {
    tmp = new CompletedExceptionally(exception);
  }
  return tmp;
}
function CompletedWithCancellation(result, onCancellation) {
  this.g1m_1 = result;
  this.h1m_1 = onCancellation;
}
protoOf(CompletedWithCancellation).toString = function () {
  return 'CompletedWithCancellation(result=' + toString_0(this.g1m_1) + ', onCancellation=' + toString(this.h1m_1) + ')';
};
protoOf(CompletedWithCancellation).hashCode = function () {
  var result = this.g1m_1 == null ? 0 : hashCode(this.g1m_1);
  result = imul(result, 31) + hashCode(this.h1m_1) | 0;
  return result;
};
protoOf(CompletedWithCancellation).equals = function (other) {
  if (this === other)
    return true;
  if (!(other instanceof CompletedWithCancellation))
    return false;
  var tmp0_other_with_cast = other instanceof CompletedWithCancellation ? other : THROW_CCE();
  if (!equals(this.g1m_1, tmp0_other_with_cast.g1m_1))
    return false;
  if (!equals(this.h1m_1, tmp0_other_with_cast.h1m_1))
    return false;
  return true;
};
function CoroutineDispatcher$Key$_init_$lambda_akl8b5(it) {
  return it instanceof CoroutineDispatcher ? it : null;
}
function Key() {
  Key_instance_0 = this;
  var tmp = Key_instance;
  AbstractCoroutineContextKey.call(this, tmp, CoroutineDispatcher$Key$_init_$lambda_akl8b5);
}
var Key_instance_0;
function Key_getInstance() {
  if (Key_instance_0 == null)
    new Key();
  return Key_instance_0;
}
function CoroutineDispatcher() {
  Key_getInstance();
  AbstractCoroutineContextElement.call(this, Key_instance);
}
protoOf(CoroutineDispatcher).j1m = function (context) {
  return true;
};
protoOf(CoroutineDispatcher).ga = function (continuation) {
  return new DispatchedContinuation(this, continuation);
};
protoOf(CoroutineDispatcher).ha = function (continuation) {
  var dispatched = continuation instanceof DispatchedContinuation ? continuation : THROW_CCE();
  dispatched.j16();
};
protoOf(CoroutineDispatcher).toString = function () {
  return get_classSimpleName(this) + '@' + get_hexAddress(this);
};
function handleCoroutineException(context, exception) {
  try {
    var tmp0_safe_receiver = context.fa(Key_instance_1);
    if (tmp0_safe_receiver == null)
      null;
    else {
      // Inline function 'kotlin.let' call
      tmp0_safe_receiver.l1m(context, exception);
      return Unit_instance;
    }
  } catch ($p) {
    if ($p instanceof Error) {
      var t = $p;
      handleCoroutineExceptionImpl(context, handlerException(exception, t));
      return Unit_instance;
    } else {
      throw $p;
    }
  }
  handleCoroutineExceptionImpl(context, exception);
}
function Key_0() {
}
var Key_instance_1;
function Key_getInstance_0() {
  return Key_instance_1;
}
function handlerException(originalException, thrownException) {
  if (originalException === thrownException)
    return originalException;
  // Inline function 'kotlin.apply' call
  // Inline function 'kotlinx.coroutines.addSuppressedThrowable' call
  return RuntimeException_init_$Create$('Exception while trying to handle coroutine exception', thrownException);
}
function CoroutineScope() {
}
function GlobalScope() {
}
protoOf(GlobalScope).k1i = function () {
  return EmptyCoroutineContext_getInstance();
};
var GlobalScope_instance;
function GlobalScope_getInstance() {
  return GlobalScope_instance;
}
var CoroutineStart_DEFAULT_instance;
var CoroutineStart_LAZY_instance;
var CoroutineStart_ATOMIC_instance;
var CoroutineStart_UNDISPATCHED_instance;
var CoroutineStart_entriesInitialized;
function CoroutineStart_initEntries() {
  if (CoroutineStart_entriesInitialized)
    return Unit_instance;
  CoroutineStart_entriesInitialized = true;
  CoroutineStart_DEFAULT_instance = new CoroutineStart('DEFAULT', 0);
  CoroutineStart_LAZY_instance = new CoroutineStart('LAZY', 1);
  CoroutineStart_ATOMIC_instance = new CoroutineStart('ATOMIC', 2);
  CoroutineStart_UNDISPATCHED_instance = new CoroutineStart('UNDISPATCHED', 3);
}
function CoroutineStart(name, ordinal) {
  Enum.call(this, name, ordinal);
}
protoOf(CoroutineStart).b1j = function (block, receiver, completion) {
  var tmp;
  switch (this.d4_1) {
    case 0:
      startCoroutineCancellable(block, receiver, completion);
      tmp = Unit_instance;
      break;
    case 2:
      startCoroutine(block, receiver, completion);
      tmp = Unit_instance;
      break;
    case 3:
      startCoroutineUndispatched(block, receiver, completion);
      tmp = Unit_instance;
      break;
    case 1:
      tmp = Unit_instance;
      break;
    default:
      noWhenBranchMatchedException();
      break;
  }
  return tmp;
};
protoOf(CoroutineStart).c1k = function () {
  return this === CoroutineStart_LAZY_getInstance();
};
function CoroutineStart_DEFAULT_getInstance() {
  CoroutineStart_initEntries();
  return CoroutineStart_DEFAULT_instance;
}
function CoroutineStart_LAZY_getInstance() {
  CoroutineStart_initEntries();
  return CoroutineStart_LAZY_instance;
}
function delta($this, unconfined) {
  return unconfined ? new Long(0, 1) : new Long(1, 0);
}
function EventLoop() {
  CoroutineDispatcher.call(this);
  this.n1m_1 = new Long(0, 0);
  this.o1m_1 = false;
  this.p1m_1 = null;
}
protoOf(EventLoop).q1m = function () {
  var tmp0_elvis_lhs = this.p1m_1;
  var tmp;
  if (tmp0_elvis_lhs == null) {
    return false;
  } else {
    tmp = tmp0_elvis_lhs;
  }
  var queue = tmp;
  var tmp1_elvis_lhs = queue.u1m();
  var tmp_0;
  if (tmp1_elvis_lhs == null) {
    return false;
  } else {
    tmp_0 = tmp1_elvis_lhs;
  }
  var task = tmp_0;
  task.c1m();
  return true;
};
protoOf(EventLoop).v1m = function (task) {
  var tmp0_elvis_lhs = this.p1m_1;
  var tmp;
  if (tmp0_elvis_lhs == null) {
    // Inline function 'kotlin.also' call
    var this_0 = new ArrayQueue();
    this.p1m_1 = this_0;
    tmp = this_0;
  } else {
    tmp = tmp0_elvis_lhs;
  }
  var queue = tmp;
  queue.w1m(task);
};
protoOf(EventLoop).x1m = function () {
  return this.n1m_1.b1(delta(this, true)) >= 0;
};
protoOf(EventLoop).y1m = function () {
  var tmp0_safe_receiver = this.p1m_1;
  var tmp1_elvis_lhs = tmp0_safe_receiver == null ? null : tmp0_safe_receiver.z1m();
  return tmp1_elvis_lhs == null ? true : tmp1_elvis_lhs;
};
protoOf(EventLoop).a1n = function (unconfined) {
  this.n1m_1 = this.n1m_1.l4(delta(this, unconfined));
  if (!unconfined)
    this.o1m_1 = true;
};
protoOf(EventLoop).b1n = function (unconfined) {
  this.n1m_1 = this.n1m_1.c1(delta(this, unconfined));
  if (this.n1m_1.b1(new Long(0, 0)) > 0)
    return Unit_instance;
  // Inline function 'kotlinx.coroutines.assert' call
  if (this.o1m_1) {
    this.c1n();
  }
};
protoOf(EventLoop).c1n = function () {
};
function ThreadLocalEventLoop() {
  ThreadLocalEventLoop_instance = this;
  this.d1n_1 = new CommonThreadLocal();
}
protoOf(ThreadLocalEventLoop).e1n = function () {
  var tmp0_elvis_lhs = this.d1n_1.g1n();
  var tmp;
  if (tmp0_elvis_lhs == null) {
    // Inline function 'kotlin.also' call
    var this_0 = createEventLoop();
    ThreadLocalEventLoop_getInstance().d1n_1.h1n(this_0);
    tmp = this_0;
  } else {
    tmp = tmp0_elvis_lhs;
  }
  return tmp;
};
var ThreadLocalEventLoop_instance;
function ThreadLocalEventLoop_getInstance() {
  if (ThreadLocalEventLoop_instance == null)
    new ThreadLocalEventLoop();
  return ThreadLocalEventLoop_instance;
}
function CompletionHandlerException(message, cause) {
  RuntimeException_init_$Init$(message, cause, this);
  captureStack(this, CompletionHandlerException);
}
function CoroutinesInternalError(message, cause) {
  Error_init_$Init$(message, cause, this);
  captureStack(this, CoroutinesInternalError);
}
function Key_1() {
}
var Key_instance_2;
function Key_getInstance_1() {
  return Key_instance_2;
}
function Job() {
}
function ParentJob() {
}
function ChildHandle() {
}
function NonDisposableHandle() {
}
protoOf(NonDisposableHandle).k1l = function () {
};
protoOf(NonDisposableHandle).r1j = function (cause) {
  return false;
};
protoOf(NonDisposableHandle).toString = function () {
  return 'NonDisposableHandle';
};
var NonDisposableHandle_instance;
function NonDisposableHandle_getInstance() {
  return NonDisposableHandle_instance;
}
function get_COMPLETING_ALREADY() {
  _init_properties_JobSupport_kt__68f172();
  return COMPLETING_ALREADY;
}
var COMPLETING_ALREADY;
function get_COMPLETING_WAITING_CHILDREN() {
  _init_properties_JobSupport_kt__68f172();
  return COMPLETING_WAITING_CHILDREN;
}
var COMPLETING_WAITING_CHILDREN;
function get_COMPLETING_RETRY() {
  _init_properties_JobSupport_kt__68f172();
  return COMPLETING_RETRY;
}
var COMPLETING_RETRY;
function get_TOO_LATE_TO_CANCEL() {
  _init_properties_JobSupport_kt__68f172();
  return TOO_LATE_TO_CANCEL;
}
var TOO_LATE_TO_CANCEL;
function get_SEALED() {
  _init_properties_JobSupport_kt__68f172();
  return SEALED;
}
var SEALED;
function get_EMPTY_NEW() {
  _init_properties_JobSupport_kt__68f172();
  return EMPTY_NEW;
}
var EMPTY_NEW;
function get_EMPTY_ACTIVE() {
  _init_properties_JobSupport_kt__68f172();
  return EMPTY_ACTIVE;
}
var EMPTY_ACTIVE;
function Empty(isActive) {
  this.i1n_1 = isActive;
}
protoOf(Empty).l1i = function () {
  return this.i1n_1;
};
protoOf(Empty).j1n = function () {
  return null;
};
protoOf(Empty).toString = function () {
  return 'Empty{' + (this.i1n_1 ? 'Active' : 'New') + '}';
};
function Incomplete() {
}
function NodeList() {
  LinkedListHead.call(this);
}
protoOf(NodeList).l1i = function () {
  return true;
};
protoOf(NodeList).j1n = function () {
  return this;
};
protoOf(NodeList).n1n = function (state) {
  // Inline function 'kotlin.text.buildString' call
  // Inline function 'kotlin.apply' call
  var this_0 = StringBuilder_init_$Create$();
  this_0.u9('List{');
  this_0.u9(state);
  this_0.u9('}[');
  var first = true;
  // Inline function 'kotlinx.coroutines.internal.LinkedListHead.forEach' call
  var cur = this.o1n_1;
  while (!equals(cur, this)) {
    if (cur instanceof JobNode) {
      var node = cur;
      if (first)
        first = false;
      else {
        this_0.u9(', ');
      }
      this_0.t9(node);
    }
    cur = cur.o1n_1;
  }
  this_0.u9(']');
  return this_0.toString();
};
protoOf(NodeList).toString = function () {
  return get_DEBUG() ? this.n1n('Active') : protoOf(LinkedListHead).toString.call(this);
};
function JobNode() {
  CompletionHandlerBase.call(this);
}
protoOf(JobNode).x1n = function () {
  var tmp = this.w1n_1;
  if (!(tmp == null))
    return tmp;
  else {
    throwUninitializedPropertyAccessException('job');
  }
};
protoOf(JobNode).l1i = function () {
  return true;
};
protoOf(JobNode).j1n = function () {
  return null;
};
protoOf(JobNode).k1l = function () {
  return this.x1n().o1j(this);
};
protoOf(JobNode).toString = function () {
  return get_classSimpleName(this) + '@' + get_hexAddress(this) + '[job@' + get_hexAddress(this.x1n()) + ']';
};
function _set_exceptionsHolder__tqm22h($this, value) {
  $this.d1o_1.kotlinx$atomicfu$value = value;
}
function _get_exceptionsHolder__nhszp($this) {
  return $this.d1o_1.kotlinx$atomicfu$value;
}
function allocateList($this) {
  return ArrayList_init_$Create$(4);
}
function finalizeFinishingState($this, state, proposedUpdate) {
  // Inline function 'kotlinx.coroutines.assert' call
  // Inline function 'kotlinx.coroutines.assert' call
  // Inline function 'kotlinx.coroutines.assert' call
  var tmp0_safe_receiver = proposedUpdate instanceof CompletedExceptionally ? proposedUpdate : null;
  var proposedException = tmp0_safe_receiver == null ? null : tmp0_safe_receiver.q1i_1;
  var wasCancelling = false;
  // Inline function 'kotlinx.coroutines.internal.synchronized' call
  wasCancelling = state.e1o();
  var exceptions = state.f1o(proposedException);
  var finalCause = getFinalRootCause($this, state, exceptions);
  if (!(finalCause == null)) {
    addSuppressedExceptions($this, finalCause, exceptions);
  }
  var finalException = finalCause;
  var finalState = finalException == null ? proposedUpdate : finalException === proposedException ? proposedUpdate : new CompletedExceptionally(finalException);
  if (!(finalException == null)) {
    var handled = cancelParent($this, finalException) || $this.y1j(finalException);
    if (handled) {
      (finalState instanceof CompletedExceptionally ? finalState : THROW_CCE()).f1m();
    }
  }
  if (!wasCancelling) {
    $this.v1j(finalException);
  }
  $this.p1i(finalState);
  var casSuccess = $this.e1i_1.atomicfu$compareAndSet(state, boxIncomplete(finalState));
  // Inline function 'kotlinx.coroutines.assert' call
  completeStateFinalization($this, state, finalState);
  return finalState;
}
function getFinalRootCause($this, state, exceptions) {
  if (exceptions.o()) {
    if (state.e1o()) {
      // Inline function 'kotlinx.coroutines.JobSupport.defaultCancellationException' call
      return new JobCancellationException(null == null ? $this.o1i() : null, null, $this);
    }
    return null;
  }
  var tmp$ret$2;
  $l$block: {
    // Inline function 'kotlin.collections.firstOrNull' call
    var _iterator__ex2g4s = exceptions.k();
    while (_iterator__ex2g4s.l()) {
      var element = _iterator__ex2g4s.m();
      if (!(element instanceof CancellationException)) {
        tmp$ret$2 = element;
        break $l$block;
      }
    }
    tmp$ret$2 = null;
  }
  var firstNonCancellation = tmp$ret$2;
  if (!(firstNonCancellation == null))
    return firstNonCancellation;
  var first = exceptions.q(0);
  if (first instanceof TimeoutCancellationException) {
    var tmp$ret$4;
    $l$block_0: {
      // Inline function 'kotlin.collections.firstOrNull' call
      var _iterator__ex2g4s_0 = exceptions.k();
      while (_iterator__ex2g4s_0.l()) {
        var element_0 = _iterator__ex2g4s_0.m();
        var tmp;
        if (!(element_0 === first)) {
          tmp = element_0 instanceof TimeoutCancellationException;
        } else {
          tmp = false;
        }
        if (tmp) {
          tmp$ret$4 = element_0;
          break $l$block_0;
        }
      }
      tmp$ret$4 = null;
    }
    var detailedTimeoutException = tmp$ret$4;
    if (!(detailedTimeoutException == null))
      return detailedTimeoutException;
  }
  return first;
}
function addSuppressedExceptions($this, rootCause, exceptions) {
  if (exceptions.n() <= 1)
    return Unit_instance;
  var seenExceptions = identitySet(exceptions.n());
  var unwrappedCause = unwrap(rootCause);
  var tmp0_iterator = exceptions.k();
  while (tmp0_iterator.l()) {
    var exception = tmp0_iterator.m();
    var unwrapped = unwrap(exception);
    var tmp;
    var tmp_0;
    if (!(unwrapped === rootCause) && !(unwrapped === unwrappedCause)) {
      tmp_0 = !(unwrapped instanceof CancellationException);
    } else {
      tmp_0 = false;
    }
    if (tmp_0) {
      tmp = seenExceptions.e(unwrapped);
    } else {
      tmp = false;
    }
    if (tmp) {
      // Inline function 'kotlinx.coroutines.addSuppressedThrowable' call
    }
  }
}
function tryFinalizeSimpleState($this, state, update) {
  // Inline function 'kotlinx.coroutines.assert' call
  // Inline function 'kotlinx.coroutines.assert' call
  if (!$this.e1i_1.atomicfu$compareAndSet(state, boxIncomplete(update)))
    return false;
  $this.v1j(null);
  $this.p1i(update);
  completeStateFinalization($this, state, update);
  return true;
}
function completeStateFinalization($this, state, update) {
  var tmp0_safe_receiver = $this.d1j();
  if (tmp0_safe_receiver == null)
    null;
  else {
    // Inline function 'kotlin.let' call
    tmp0_safe_receiver.k1l();
    $this.c1j(NonDisposableHandle_instance);
  }
  var tmp1_safe_receiver = update instanceof CompletedExceptionally ? update : null;
  var cause = tmp1_safe_receiver == null ? null : tmp1_safe_receiver.q1i_1;
  if (state instanceof JobNode) {
    try {
      state.invoke(cause);
    } catch ($p) {
      if ($p instanceof Error) {
        var ex = $p;
        $this.w1i(new CompletionHandlerException('Exception in completion handler ' + toString(state) + ' for ' + $this.toString(), ex));
      } else {
        throw $p;
      }
    }
  } else {
    var tmp2_safe_receiver = state.j1n();
    if (tmp2_safe_receiver == null)
      null;
    else {
      notifyCompletion($this, tmp2_safe_receiver, cause);
    }
  }
}
function notifyCancelling($this, list, cause) {
  $this.v1j(cause);
  // Inline function 'kotlinx.coroutines.JobSupport.notifyHandlers' call
  var exception = null;
  // Inline function 'kotlinx.coroutines.internal.LinkedListHead.forEach' call
  var cur = list.o1n_1;
  while (!equals(cur, list)) {
    if (cur instanceof JobCancellingNode) {
      var node = cur;
      try {
        node.invoke(cause);
      } catch ($p) {
        if ($p instanceof Error) {
          var ex = $p;
          var tmp0_safe_receiver = exception;
          var tmp;
          if (tmp0_safe_receiver == null) {
            tmp = null;
          } else {
            // Inline function 'kotlin.apply' call
            // Inline function 'kotlinx.coroutines.addSuppressedThrowable' call
            tmp = tmp0_safe_receiver;
          }
          if (tmp == null) {
            // Inline function 'kotlin.run' call
            exception = new CompletionHandlerException('Exception in completion handler ' + node.toString() + ' for ' + $this.toString(), ex);
          }
        } else {
          throw $p;
        }
      }
    }
    cur = cur.o1n_1;
  }
  var tmp0_safe_receiver_0 = exception;
  if (tmp0_safe_receiver_0 == null)
    null;
  else {
    // Inline function 'kotlin.let' call
    $this.w1i(tmp0_safe_receiver_0);
  }
  cancelParent($this, cause);
}
function cancelParent($this, cause) {
  if ($this.w1j())
    return true;
  var isCancellation = cause instanceof CancellationException;
  var parent = $this.d1j();
  if (parent === null || parent === NonDisposableHandle_instance) {
    return isCancellation;
  }
  return parent.r1j(cause) || isCancellation;
}
function notifyCompletion($this, _this__u8e3s4, cause) {
  // Inline function 'kotlinx.coroutines.JobSupport.notifyHandlers' call
  var exception = null;
  // Inline function 'kotlinx.coroutines.internal.LinkedListHead.forEach' call
  var cur = _this__u8e3s4.o1n_1;
  while (!equals(cur, _this__u8e3s4)) {
    if (cur instanceof JobNode) {
      var node = cur;
      try {
        node.invoke(cause);
      } catch ($p) {
        if ($p instanceof Error) {
          var ex = $p;
          var tmp0_safe_receiver = exception;
          var tmp;
          if (tmp0_safe_receiver == null) {
            tmp = null;
          } else {
            // Inline function 'kotlin.apply' call
            // Inline function 'kotlinx.coroutines.addSuppressedThrowable' call
            tmp = tmp0_safe_receiver;
          }
          if (tmp == null) {
            // Inline function 'kotlin.run' call
            exception = new CompletionHandlerException('Exception in completion handler ' + node.toString() + ' for ' + $this.toString(), ex);
          }
        } else {
          throw $p;
        }
      }
    }
    cur = cur.o1n_1;
  }
  var tmp0_safe_receiver_0 = exception;
  if (tmp0_safe_receiver_0 == null)
    null;
  else {
    // Inline function 'kotlin.let' call
    $this.w1i(tmp0_safe_receiver_0);
  }
  return Unit_instance;
}
function startInternal($this, state) {
  if (state instanceof Empty) {
    if (state.i1n_1)
      return 0;
    if (!$this.e1i_1.atomicfu$compareAndSet(state, get_EMPTY_ACTIVE()))
      return -1;
    $this.h1j();
    return 1;
  } else {
    if (state instanceof InactiveNodeList) {
      if (!$this.e1i_1.atomicfu$compareAndSet(state, state.g1o_1))
        return -1;
      $this.h1j();
      return 1;
    } else {
      return 0;
    }
  }
}
function makeNode($this, handler, onCancelling) {
  var tmp;
  if (onCancelling) {
    var tmp0_elvis_lhs = handler instanceof JobCancellingNode ? handler : null;
    tmp = tmp0_elvis_lhs == null ? new InvokeOnCancelling(handler) : tmp0_elvis_lhs;
  } else {
    var tmp1_safe_receiver = handler instanceof JobNode ? handler : null;
    var tmp_0;
    if (tmp1_safe_receiver == null) {
      tmp_0 = null;
    } else {
      // Inline function 'kotlin.also' call
      // Inline function 'kotlinx.coroutines.assert' call
      tmp_0 = tmp1_safe_receiver;
    }
    var tmp2_elvis_lhs = tmp_0;
    tmp = tmp2_elvis_lhs == null ? new InvokeOnCompletion(handler) : tmp2_elvis_lhs;
  }
  var node = tmp;
  node.w1n_1 = $this;
  return node;
}
function addLastAtomic($this, expect, list, node) {
  var tmp$ret$1;
  $l$block: {
    // Inline function 'kotlinx.coroutines.internal.LinkedListNode.addLastIf' call
    if (!($this.e1j() === expect)) {
      tmp$ret$1 = false;
      break $l$block;
    }
    list.r1n(node);
    tmp$ret$1 = true;
  }
  return tmp$ret$1;
}
function promoteEmptyToNodeList($this, state) {
  var list = new NodeList();
  var update = state.i1n_1 ? list : new InactiveNodeList(list);
  $this.e1i_1.atomicfu$compareAndSet(state, update);
}
function promoteSingleToNodeList($this, state) {
  state.z1n(new NodeList());
  // Inline function 'kotlinx.coroutines.internal.LinkedListNode.nextNode' call
  var list = state.o1n_1;
  $this.e1i_1.atomicfu$compareAndSet(state, list);
}
function cancelMakeCompleting($this, cause) {
  // Inline function 'kotlinx.coroutines.JobSupport.loopOnState' call
  while (true) {
    var state = $this.e1j();
    var tmp;
    if (!(!(state == null) ? isInterface(state, Incomplete) : false)) {
      tmp = true;
    } else {
      var tmp_0;
      if (state instanceof Finishing) {
        tmp_0 = state.h1o();
      } else {
        tmp_0 = false;
      }
      tmp = tmp_0;
    }
    if (tmp) {
      return get_COMPLETING_ALREADY();
    }
    var proposedUpdate = new CompletedExceptionally(createCauseException($this, cause));
    var finalState = tryMakeCompleting($this, state, proposedUpdate);
    if (!(finalState === get_COMPLETING_RETRY()))
      return finalState;
  }
}
function createCauseException($this, cause) {
  var tmp;
  if (cause == null ? true : cause instanceof Error) {
    var tmp_0;
    if (cause == null) {
      // Inline function 'kotlinx.coroutines.JobSupport.defaultCancellationException' call
      tmp_0 = new JobCancellationException(null == null ? $this.o1i() : null, null, $this);
    } else {
      tmp_0 = cause;
    }
    tmp = tmp_0;
  } else {
    tmp = ((!(cause == null) ? isInterface(cause, ParentJob) : false) ? cause : THROW_CCE()).t1j();
  }
  return tmp;
}
function makeCancelling($this, cause) {
  var causeExceptionCache = null;
  // Inline function 'kotlinx.coroutines.JobSupport.loopOnState' call
  while (true) {
    var tmp1 = $this.e1j();
    $l$block: {
      if (tmp1 instanceof Finishing) {
        // Inline function 'kotlinx.coroutines.internal.synchronized' call
        if (tmp1.i1o())
          return get_TOO_LATE_TO_CANCEL();
        var wasCancelling = tmp1.e1o();
        if (!(cause == null) || !wasCancelling) {
          var tmp0_elvis_lhs = causeExceptionCache;
          var tmp;
          if (tmp0_elvis_lhs == null) {
            // Inline function 'kotlin.also' call
            var this_0 = createCauseException($this, cause);
            causeExceptionCache = this_0;
            tmp = this_0;
          } else {
            tmp = tmp0_elvis_lhs;
          }
          var causeException = tmp;
          tmp1.j1o(causeException);
        }
        // Inline function 'kotlin.takeIf' call
        var this_1 = tmp1.k1o();
        var tmp_0;
        if (!wasCancelling) {
          tmp_0 = this_1;
        } else {
          tmp_0 = null;
        }
        var notifyRootCause = tmp_0;
        if (notifyRootCause == null)
          null;
        else {
          // Inline function 'kotlin.let' call
          notifyCancelling($this, tmp1.a1o_1, notifyRootCause);
        }
        return get_COMPLETING_ALREADY();
      } else {
        if (!(tmp1 == null) ? isInterface(tmp1, Incomplete) : false) {
          var tmp2_elvis_lhs = causeExceptionCache;
          var tmp_1;
          if (tmp2_elvis_lhs == null) {
            // Inline function 'kotlin.also' call
            var this_2 = createCauseException($this, cause);
            causeExceptionCache = this_2;
            tmp_1 = this_2;
          } else {
            tmp_1 = tmp2_elvis_lhs;
          }
          var causeException_0 = tmp_1;
          if (tmp1.l1i()) {
            if (tryMakeCancelling($this, tmp1, causeException_0))
              return get_COMPLETING_ALREADY();
          } else {
            var finalState = tryMakeCompleting($this, tmp1, new CompletedExceptionally(causeException_0));
            if (finalState === get_COMPLETING_ALREADY()) {
              // Inline function 'kotlin.error' call
              var message = 'Cannot happen in ' + toString_0(tmp1);
              throw IllegalStateException_init_$Create$(toString(message));
            } else if (finalState === get_COMPLETING_RETRY()) {
              break $l$block;
            } else
              return finalState;
          }
        } else {
          return get_TOO_LATE_TO_CANCEL();
        }
      }
    }
  }
}
function getOrPromoteCancellingList($this, state) {
  var tmp1_elvis_lhs = state.j1n();
  var tmp;
  if (tmp1_elvis_lhs == null) {
    var tmp_0;
    if (state instanceof Empty) {
      tmp_0 = new NodeList();
    } else {
      if (state instanceof JobNode) {
        promoteSingleToNodeList($this, state);
        tmp_0 = null;
      } else {
        var message = 'State should have list: ' + toString(state);
        throw IllegalStateException_init_$Create$(toString(message));
      }
    }
    tmp = tmp_0;
  } else {
    tmp = tmp1_elvis_lhs;
  }
  return tmp;
}
function tryMakeCancelling($this, state, rootCause) {
  // Inline function 'kotlinx.coroutines.assert' call
  // Inline function 'kotlinx.coroutines.assert' call
  var tmp0_elvis_lhs = getOrPromoteCancellingList($this, state);
  var tmp;
  if (tmp0_elvis_lhs == null) {
    return false;
  } else {
    tmp = tmp0_elvis_lhs;
  }
  var list = tmp;
  var cancelling = new Finishing(list, false, rootCause);
  if (!$this.e1i_1.atomicfu$compareAndSet(state, cancelling))
    return false;
  notifyCancelling($this, list, rootCause);
  return true;
}
function tryMakeCompleting($this, state, proposedUpdate) {
  if (!(!(state == null) ? isInterface(state, Incomplete) : false))
    return get_COMPLETING_ALREADY();
  var tmp;
  var tmp_0;
  var tmp_1;
  if (state instanceof Empty) {
    tmp_1 = true;
  } else {
    tmp_1 = state instanceof JobNode;
  }
  if (tmp_1) {
    tmp_0 = !(state instanceof ChildHandleNode);
  } else {
    tmp_0 = false;
  }
  if (tmp_0) {
    tmp = !(proposedUpdate instanceof CompletedExceptionally);
  } else {
    tmp = false;
  }
  if (tmp) {
    if (tryFinalizeSimpleState($this, state, proposedUpdate)) {
      return proposedUpdate;
    }
    return get_COMPLETING_RETRY();
  }
  return tryMakeCompletingSlowPath($this, state, proposedUpdate);
}
function tryMakeCompletingSlowPath($this, state, proposedUpdate) {
  var tmp0_elvis_lhs = getOrPromoteCancellingList($this, state);
  var tmp;
  if (tmp0_elvis_lhs == null) {
    return get_COMPLETING_RETRY();
  } else {
    tmp = tmp0_elvis_lhs;
  }
  var list = tmp;
  var tmp1_elvis_lhs = state instanceof Finishing ? state : null;
  var finishing = tmp1_elvis_lhs == null ? new Finishing(list, false, null) : tmp1_elvis_lhs;
  var notifyRootCause = null;
  // Inline function 'kotlinx.coroutines.internal.synchronized' call
  if (finishing.h1o())
    return get_COMPLETING_ALREADY();
  finishing.l1o(true);
  if (!(finishing === state)) {
    if (!$this.e1i_1.atomicfu$compareAndSet(state, finishing))
      return get_COMPLETING_RETRY();
  }
  // Inline function 'kotlinx.coroutines.assert' call
  var wasCancelling = finishing.e1o();
  var tmp0_safe_receiver = proposedUpdate instanceof CompletedExceptionally ? proposedUpdate : null;
  if (tmp0_safe_receiver == null)
    null;
  else {
    // Inline function 'kotlin.let' call
    finishing.j1o(tmp0_safe_receiver.q1i_1);
  }
  // Inline function 'kotlin.takeIf' call
  var this_0 = finishing.k1o();
  var tmp_0;
  if (!wasCancelling) {
    tmp_0 = this_0;
  } else {
    tmp_0 = null;
  }
  notifyRootCause = tmp_0;
  var tmp2_safe_receiver = notifyRootCause;
  if (tmp2_safe_receiver == null)
    null;
  else {
    // Inline function 'kotlin.let' call
    notifyCancelling($this, list, tmp2_safe_receiver);
  }
  var child = firstChild($this, state);
  if (!(child == null) && tryWaitForChild($this, finishing, child, proposedUpdate))
    return get_COMPLETING_WAITING_CHILDREN();
  return finalizeFinishingState($this, finishing, proposedUpdate);
}
function _get_exceptionOrNull__b3j7js($this, _this__u8e3s4) {
  var tmp0_safe_receiver = _this__u8e3s4 instanceof CompletedExceptionally ? _this__u8e3s4 : null;
  return tmp0_safe_receiver == null ? null : tmp0_safe_receiver.q1i_1;
}
function firstChild($this, state) {
  var tmp1_elvis_lhs = state instanceof ChildHandleNode ? state : null;
  var tmp;
  if (tmp1_elvis_lhs == null) {
    var tmp0_safe_receiver = state.j1n();
    tmp = tmp0_safe_receiver == null ? null : nextChild($this, tmp0_safe_receiver);
  } else {
    tmp = tmp1_elvis_lhs;
  }
  return tmp;
}
function tryWaitForChild($this, state, child, proposedUpdate) {
  var $this_0 = $this;
  var state_0 = state;
  var child_0 = child;
  var proposedUpdate_0 = proposedUpdate;
  $l$1: do {
    $l$0: do {
      var tmp = child_0.q1o_1;
      // Inline function 'kotlinx.coroutines.asHandler' call
      // Inline function 'kotlin.js.asDynamic' call
      var tmp$ret$1 = new ChildCompletion($this_0, state_0, child_0, proposedUpdate_0);
      var handle = tmp.n1j(VOID, false, tmp$ret$1);
      if (!(handle === NonDisposableHandle_instance))
        return true;
      var tmp0_elvis_lhs = nextChild($this_0, child_0);
      var tmp_0;
      if (tmp0_elvis_lhs == null) {
        return false;
      } else {
        tmp_0 = tmp0_elvis_lhs;
      }
      var nextChild_0 = tmp_0;
      var tmp0 = $this_0;
      var tmp1 = state_0;
      var tmp3 = proposedUpdate_0;
      $this_0 = tmp0;
      state_0 = tmp1;
      child_0 = nextChild_0;
      proposedUpdate_0 = tmp3;
      continue $l$0;
    }
     while (false);
  }
   while (true);
}
function continueCompleting($this, state, lastChild, proposedUpdate) {
  // Inline function 'kotlinx.coroutines.assert' call
  var waitChild = nextChild($this, lastChild);
  if (!(waitChild == null) && tryWaitForChild($this, state, waitChild, proposedUpdate))
    return Unit_instance;
  var finalState = finalizeFinishingState($this, state, proposedUpdate);
  $this.v1i(finalState);
}
function nextChild($this, _this__u8e3s4) {
  var cur = _this__u8e3s4;
  $l$loop: while (true) {
    // Inline function 'kotlinx.coroutines.internal.LinkedListNode.isRemoved' call
    if (!cur.q1n_1) {
      break $l$loop;
    }
    // Inline function 'kotlinx.coroutines.internal.LinkedListNode.prevNode' call
    cur = cur.p1n_1;
  }
  $l$loop_0: while (true) {
    // Inline function 'kotlinx.coroutines.internal.LinkedListNode.nextNode' call
    cur = cur.o1n_1;
    // Inline function 'kotlinx.coroutines.internal.LinkedListNode.isRemoved' call
    if (cur.q1n_1)
      continue $l$loop_0;
    if (cur instanceof ChildHandleNode)
      return cur;
    if (cur instanceof NodeList)
      return null;
  }
}
function stateString($this, state) {
  var tmp;
  if (state instanceof Finishing) {
    tmp = state.e1o() ? 'Cancelling' : state.h1o() ? 'Completing' : 'Active';
  } else {
    if (!(state == null) ? isInterface(state, Incomplete) : false) {
      tmp = state.l1i() ? 'Active' : 'New';
    } else {
      if (state instanceof CompletedExceptionally) {
        tmp = 'Cancelled';
      } else {
        tmp = 'Completed';
      }
    }
  }
  return tmp;
}
function Finishing(list, isCompleting, rootCause) {
  this.a1o_1 = list;
  this.b1o_1 = atomic$boolean$1(isCompleting);
  this.c1o_1 = atomic$ref$1(rootCause);
  this.d1o_1 = atomic$ref$1(null);
}
protoOf(Finishing).j1n = function () {
  return this.a1o_1;
};
protoOf(Finishing).l1o = function (value) {
  this.b1o_1.kotlinx$atomicfu$value = value;
};
protoOf(Finishing).h1o = function () {
  return this.b1o_1.kotlinx$atomicfu$value;
};
protoOf(Finishing).r1o = function (value) {
  this.c1o_1.kotlinx$atomicfu$value = value;
};
protoOf(Finishing).k1o = function () {
  return this.c1o_1.kotlinx$atomicfu$value;
};
protoOf(Finishing).i1o = function () {
  return _get_exceptionsHolder__nhszp(this) === get_SEALED();
};
protoOf(Finishing).e1o = function () {
  return !(this.k1o() == null);
};
protoOf(Finishing).l1i = function () {
  return this.k1o() == null;
};
protoOf(Finishing).f1o = function (proposedException) {
  var eh = _get_exceptionsHolder__nhszp(this);
  var tmp;
  if (eh == null) {
    tmp = allocateList(this);
  } else {
    if (eh instanceof Error) {
      // Inline function 'kotlin.also' call
      var this_0 = allocateList(this);
      this_0.e(eh);
      tmp = this_0;
    } else {
      if (eh instanceof ArrayList) {
        tmp = eh instanceof ArrayList ? eh : THROW_CCE();
      } else {
        var message = 'State is ' + toString_0(eh);
        throw IllegalStateException_init_$Create$(toString(message));
      }
    }
  }
  var list = tmp;
  var rootCause = this.k1o();
  if (rootCause == null)
    null;
  else {
    // Inline function 'kotlin.let' call
    list.x3(0, rootCause);
  }
  if (!(proposedException == null) && !equals(proposedException, rootCause)) {
    list.e(proposedException);
  }
  _set_exceptionsHolder__tqm22h(this, get_SEALED());
  return list;
};
protoOf(Finishing).j1o = function (exception) {
  var rootCause = this.k1o();
  if (rootCause == null) {
    this.r1o(exception);
    return Unit_instance;
  }
  if (exception === rootCause)
    return Unit_instance;
  var eh = _get_exceptionsHolder__nhszp(this);
  if (eh == null) {
    _set_exceptionsHolder__tqm22h(this, exception);
  } else {
    if (eh instanceof Error) {
      if (exception === eh)
        return Unit_instance;
      // Inline function 'kotlin.apply' call
      var this_0 = allocateList(this);
      this_0.e(eh);
      this_0.e(exception);
      _set_exceptionsHolder__tqm22h(this, this_0);
    } else {
      if (eh instanceof ArrayList) {
        (eh instanceof ArrayList ? eh : THROW_CCE()).e(exception);
      } else {
        // Inline function 'kotlin.error' call
        var message = 'State is ' + toString_0(eh);
        throw IllegalStateException_init_$Create$(toString(message));
      }
    }
  }
};
protoOf(Finishing).toString = function () {
  return 'Finishing[cancelling=' + this.e1o() + ', completing=' + this.h1o() + ', rootCause=' + toString_0(this.k1o()) + ', exceptions=' + toString_0(_get_exceptionsHolder__nhszp(this)) + ', list=' + this.a1o_1.toString() + ']';
};
function ChildCompletion(parent, state, child, proposedUpdate) {
  JobNode.call(this);
  this.w1o_1 = parent;
  this.x1o_1 = state;
  this.y1o_1 = child;
  this.z1o_1 = proposedUpdate;
}
protoOf(ChildCompletion).a1p = function (cause) {
  continueCompleting(this.w1o_1, this.x1o_1, this.y1o_1, this.z1o_1);
};
protoOf(ChildCompletion).invoke = function (cause) {
  return this.a1p(cause);
};
function JobSupport(active) {
  this.e1i_1 = atomic$ref$1(active ? get_EMPTY_ACTIVE() : get_EMPTY_NEW());
  this.f1i_1 = atomic$ref$1(null);
}
protoOf(JobSupport).v = function () {
  return Key_instance_2;
};
protoOf(JobSupport).c1j = function (value) {
  this.f1i_1.kotlinx$atomicfu$value = value;
};
protoOf(JobSupport).d1j = function () {
  return this.f1i_1.kotlinx$atomicfu$value;
};
protoOf(JobSupport).g1i = function (parent) {
  // Inline function 'kotlinx.coroutines.assert' call
  if (parent == null) {
    this.c1j(NonDisposableHandle_instance);
    return Unit_instance;
  }
  parent.g1j();
  var handle = parent.u1j(this);
  this.c1j(handle);
  if (this.f1j()) {
    handle.k1l();
    this.c1j(NonDisposableHandle_instance);
  }
};
protoOf(JobSupport).e1j = function () {
  // Inline function 'kotlinx.atomicfu.loop' call
  var this_0 = this.e1i_1;
  while (true) {
    var state = this_0.kotlinx$atomicfu$value;
    if (!(state instanceof OpDescriptor))
      return state;
    state.b1p(this);
  }
};
protoOf(JobSupport).l1i = function () {
  var state = this.e1j();
  var tmp;
  if (!(state == null) ? isInterface(state, Incomplete) : false) {
    tmp = state.l1i();
  } else {
    tmp = false;
  }
  return tmp;
};
protoOf(JobSupport).f1j = function () {
  var tmp = this.e1j();
  return !(!(tmp == null) ? isInterface(tmp, Incomplete) : false);
};
protoOf(JobSupport).g1j = function () {
  // Inline function 'kotlinx.coroutines.JobSupport.loopOnState' call
  while (true) {
    var state = this.e1j();
    var tmp0_subject = startInternal(this, state);
    if (tmp0_subject === 0)
      return false;
    else if (tmp0_subject === 1)
      return true;
  }
};
protoOf(JobSupport).h1j = function () {
};
protoOf(JobSupport).i1j = function () {
  var state = this.e1j();
  var tmp;
  if (state instanceof Finishing) {
    var tmp0_safe_receiver = state.k1o();
    var tmp1_elvis_lhs = tmp0_safe_receiver == null ? null : this.j1j(tmp0_safe_receiver, get_classSimpleName(this) + ' is cancelling');
    var tmp_0;
    if (tmp1_elvis_lhs == null) {
      var message = 'Job is still new or active: ' + this.toString();
      throw IllegalStateException_init_$Create$(toString(message));
    } else {
      tmp_0 = tmp1_elvis_lhs;
    }
    tmp = tmp_0;
  } else {
    if (!(state == null) ? isInterface(state, Incomplete) : false) {
      var message_0 = 'Job is still new or active: ' + this.toString();
      throw IllegalStateException_init_$Create$(toString(message_0));
    } else {
      if (state instanceof CompletedExceptionally) {
        tmp = this.k1j(state.q1i_1);
      } else {
        tmp = new JobCancellationException(get_classSimpleName(this) + ' has completed normally', null, this);
      }
    }
  }
  return tmp;
};
protoOf(JobSupport).j1j = function (_this__u8e3s4, message) {
  var tmp0_elvis_lhs = _this__u8e3s4 instanceof CancellationException ? _this__u8e3s4 : null;
  var tmp;
  if (tmp0_elvis_lhs == null) {
    // Inline function 'kotlinx.coroutines.JobSupport.defaultCancellationException' call
    tmp = new JobCancellationException(message == null ? this.o1i() : message, _this__u8e3s4, this);
  } else {
    tmp = tmp0_elvis_lhs;
  }
  return tmp;
};
protoOf(JobSupport).k1j = function (_this__u8e3s4, message, $super) {
  message = message === VOID ? null : message;
  return $super === VOID ? this.j1j(_this__u8e3s4, message) : $super.j1j.call(this, _this__u8e3s4, message);
};
protoOf(JobSupport).l1j = function (handler) {
  return this.m1j(false, true, handler);
};
protoOf(JobSupport).m1j = function (onCancelling, invokeImmediately, handler) {
  var node = makeNode(this, handler, onCancelling);
  // Inline function 'kotlinx.coroutines.JobSupport.loopOnState' call
  while (true) {
    var tmp1 = this.e1j();
    $l$block: {
      if (tmp1 instanceof Empty) {
        if (tmp1.i1n_1) {
          if (this.e1i_1.atomicfu$compareAndSet(tmp1, node))
            return node;
        } else {
          promoteEmptyToNodeList(this, tmp1);
        }
      } else {
        if (!(tmp1 == null) ? isInterface(tmp1, Incomplete) : false) {
          var list = tmp1.j1n();
          if (list == null) {
            promoteSingleToNodeList(this, tmp1 instanceof JobNode ? tmp1 : THROW_CCE());
          } else {
            var rootCause = null;
            var handle = NonDisposableHandle_instance;
            var tmp;
            if (onCancelling) {
              tmp = tmp1 instanceof Finishing;
            } else {
              tmp = false;
            }
            if (tmp) {
              // Inline function 'kotlinx.coroutines.internal.synchronized' call
              rootCause = tmp1.k1o();
              var tmp_0;
              if (rootCause == null) {
                tmp_0 = true;
              } else {
                var tmp_1;
                // Inline function 'kotlinx.coroutines.isHandlerOf' call
                if (handler instanceof ChildHandleNode) {
                  tmp_1 = !tmp1.h1o();
                } else {
                  tmp_1 = false;
                }
                tmp_0 = tmp_1;
              }
              if (tmp_0) {
                if (!addLastAtomic(this, tmp1, list, node)) {
                  break $l$block;
                }
                if (rootCause == null)
                  return node;
                handle = node;
              }
            }
            if (!(rootCause == null)) {
              if (invokeImmediately) {
                invokeIt(handler, rootCause);
              }
              return handle;
            } else {
              if (addLastAtomic(this, tmp1, list, node))
                return node;
            }
          }
        } else {
          if (invokeImmediately) {
            var tmp1_safe_receiver = tmp1 instanceof CompletedExceptionally ? tmp1 : null;
            invokeIt(handler, tmp1_safe_receiver == null ? null : tmp1_safe_receiver.q1i_1);
          }
          return NonDisposableHandle_instance;
        }
      }
    }
  }
};
protoOf(JobSupport).o1j = function (node) {
  // Inline function 'kotlinx.coroutines.JobSupport.loopOnState' call
  while (true) {
    var state = this.e1j();
    if (state instanceof JobNode) {
      if (!(state === node))
        return Unit_instance;
      if (this.e1i_1.atomicfu$compareAndSet(state, get_EMPTY_ACTIVE()))
        return Unit_instance;
    } else {
      if (!(state == null) ? isInterface(state, Incomplete) : false) {
        if (!(state.j1n() == null)) {
          node.y1n();
        }
        return Unit_instance;
      } else {
        return Unit_instance;
      }
    }
  }
};
protoOf(JobSupport).p1j = function () {
  return false;
};
protoOf(JobSupport).o1i = function () {
  return 'Job was cancelled';
};
protoOf(JobSupport).q1j = function (parentJob) {
  this.s1j(parentJob);
};
protoOf(JobSupport).r1j = function (cause) {
  if (cause instanceof CancellationException)
    return true;
  return this.s1j(cause) && this.x1j();
};
protoOf(JobSupport).s1j = function (cause) {
  var finalState = get_COMPLETING_ALREADY();
  if (this.p1j()) {
    finalState = cancelMakeCompleting(this, cause);
    if (finalState === get_COMPLETING_WAITING_CHILDREN())
      return true;
  }
  if (finalState === get_COMPLETING_ALREADY()) {
    finalState = makeCancelling(this, cause);
  }
  var tmp;
  if (finalState === get_COMPLETING_ALREADY()) {
    tmp = true;
  } else if (finalState === get_COMPLETING_WAITING_CHILDREN()) {
    tmp = true;
  } else if (finalState === get_TOO_LATE_TO_CANCEL()) {
    tmp = false;
  } else {
    this.v1i(finalState);
    tmp = true;
  }
  return tmp;
};
protoOf(JobSupport).t1j = function () {
  var state = this.e1j();
  var tmp;
  if (state instanceof Finishing) {
    tmp = state.k1o();
  } else {
    if (state instanceof CompletedExceptionally) {
      tmp = state.q1i_1;
    } else {
      if (!(state == null) ? isInterface(state, Incomplete) : false) {
        var message = 'Cannot be cancelling child in this state: ' + toString_0(state);
        throw IllegalStateException_init_$Create$(toString(message));
      } else {
        tmp = null;
      }
    }
  }
  var rootCause = tmp;
  var tmp1_elvis_lhs = rootCause instanceof CancellationException ? rootCause : null;
  return tmp1_elvis_lhs == null ? new JobCancellationException('Parent job is ' + stateString(this, state), rootCause, this) : tmp1_elvis_lhs;
};
protoOf(JobSupport).t1i = function (proposedUpdate) {
  // Inline function 'kotlinx.coroutines.JobSupport.loopOnState' call
  while (true) {
    var tmp1 = this.e1j();
    $l$block: {
      var finalState = tryMakeCompleting(this, tmp1, proposedUpdate);
      if (finalState === get_COMPLETING_ALREADY())
        throw IllegalStateException_init_$Create$_0('Job ' + this.toString() + ' is already complete or completing, ' + ('but is being completed with ' + toString_0(proposedUpdate)), _get_exceptionOrNull__b3j7js(this, proposedUpdate));
      else if (finalState === get_COMPLETING_RETRY()) {
        break $l$block;
      } else
        return finalState;
    }
  }
};
protoOf(JobSupport).u1j = function (child) {
  // Inline function 'kotlinx.coroutines.asHandler' call
  // Inline function 'kotlin.js.asDynamic' call
  var tmp$ret$1 = new ChildHandleNode(child);
  var tmp = this.n1j(true, VOID, tmp$ret$1);
  return isInterface(tmp, ChildHandle) ? tmp : THROW_CCE();
};
protoOf(JobSupport).w1i = function (exception) {
  throw exception;
};
protoOf(JobSupport).v1j = function (cause) {
};
protoOf(JobSupport).w1j = function () {
  return false;
};
protoOf(JobSupport).x1j = function () {
  return true;
};
protoOf(JobSupport).y1j = function (exception) {
  return false;
};
protoOf(JobSupport).p1i = function (state) {
};
protoOf(JobSupport).v1i = function (state) {
};
protoOf(JobSupport).toString = function () {
  return this.z1j() + '@' + get_hexAddress(this);
};
protoOf(JobSupport).z1j = function () {
  return this.x1i() + '{' + stateString(this, this.e1j()) + '}';
};
protoOf(JobSupport).x1i = function () {
  return get_classSimpleName(this);
};
protoOf(JobSupport).a1k = function () {
  var state = this.e1j();
  // Inline function 'kotlin.check' call
  if (!!(!(state == null) ? isInterface(state, Incomplete) : false)) {
    var message = 'This job has not completed yet';
    throw IllegalStateException_init_$Create$(toString(message));
  }
  return _get_exceptionOrNull__b3j7js(this, state);
};
protoOf(JobSupport).b1k = function () {
  var state = this.e1j();
  // Inline function 'kotlin.check' call
  if (!!(!(state == null) ? isInterface(state, Incomplete) : false)) {
    var message = 'This job has not completed yet';
    throw IllegalStateException_init_$Create$(toString(message));
  }
  if (state instanceof CompletedExceptionally)
    throw state.q1i_1;
  return unboxState(state);
};
function boxIncomplete(_this__u8e3s4) {
  _init_properties_JobSupport_kt__68f172();
  var tmp;
  if (!(_this__u8e3s4 == null) ? isInterface(_this__u8e3s4, Incomplete) : false) {
    tmp = new IncompleteStateBox(_this__u8e3s4);
  } else {
    tmp = _this__u8e3s4;
  }
  return tmp;
}
function JobCancellingNode() {
  JobNode.call(this);
}
function InactiveNodeList(list) {
  this.g1o_1 = list;
}
protoOf(InactiveNodeList).j1n = function () {
  return this.g1o_1;
};
protoOf(InactiveNodeList).l1i = function () {
  return false;
};
protoOf(InactiveNodeList).toString = function () {
  return get_DEBUG() ? this.g1o_1.n1n('New') : anyToString(this);
};
function ChildHandleNode(childJob) {
  JobCancellingNode.call(this);
  this.q1o_1 = childJob;
}
protoOf(ChildHandleNode).a1p = function (cause) {
  return this.q1o_1.q1j(this.x1n());
};
protoOf(ChildHandleNode).invoke = function (cause) {
  return this.a1p(cause);
};
protoOf(ChildHandleNode).r1j = function (cause) {
  return this.x1n().r1j(cause);
};
function InvokeOnCancelling(handler) {
  JobCancellingNode.call(this);
  this.g1p_1 = handler;
  this.h1p_1 = atomic$int$1(0);
}
protoOf(InvokeOnCancelling).a1p = function (cause) {
  if (this.h1p_1.atomicfu$compareAndSet(0, 1))
    this.g1p_1(cause);
};
protoOf(InvokeOnCancelling).invoke = function (cause) {
  return this.a1p(cause);
};
function InvokeOnCompletion(handler) {
  JobNode.call(this);
  this.m1p_1 = handler;
}
protoOf(InvokeOnCompletion).a1p = function (cause) {
  return this.m1p_1(cause);
};
protoOf(InvokeOnCompletion).invoke = function (cause) {
  return this.a1p(cause);
};
function unboxState(_this__u8e3s4) {
  _init_properties_JobSupport_kt__68f172();
  var tmp0_safe_receiver = _this__u8e3s4 instanceof IncompleteStateBox ? _this__u8e3s4 : null;
  var tmp1_elvis_lhs = tmp0_safe_receiver == null ? null : tmp0_safe_receiver.n1p_1;
  return tmp1_elvis_lhs == null ? _this__u8e3s4 : tmp1_elvis_lhs;
}
function IncompleteStateBox(state) {
  this.n1p_1 = state;
}
function ChildContinuation(child) {
  JobCancellingNode.call(this);
  this.s1p_1 = child;
}
protoOf(ChildContinuation).a1p = function (cause) {
  this.s1p_1.w1l(this.s1p_1.x1l(this.x1n()));
};
protoOf(ChildContinuation).invoke = function (cause) {
  return this.a1p(cause);
};
var properties_initialized_JobSupport_kt_5iq8a4;
function _init_properties_JobSupport_kt__68f172() {
  if (!properties_initialized_JobSupport_kt_5iq8a4) {
    properties_initialized_JobSupport_kt_5iq8a4 = true;
    COMPLETING_ALREADY = new Symbol('COMPLETING_ALREADY');
    COMPLETING_WAITING_CHILDREN = new Symbol('COMPLETING_WAITING_CHILDREN');
    COMPLETING_RETRY = new Symbol('COMPLETING_RETRY');
    TOO_LATE_TO_CANCEL = new Symbol('TOO_LATE_TO_CANCEL');
    SEALED = new Symbol('SEALED');
    EMPTY_NEW = new Empty(false);
    EMPTY_ACTIVE = new Empty(true);
  }
}
function MainCoroutineDispatcher() {
  CoroutineDispatcher.call(this);
}
protoOf(MainCoroutineDispatcher).toString = function () {
  var tmp0_elvis_lhs = this.v1p();
  return tmp0_elvis_lhs == null ? get_classSimpleName(this) + '@' + get_hexAddress(this) : tmp0_elvis_lhs;
};
protoOf(MainCoroutineDispatcher).v1p = function () {
  var main = Dispatchers_getInstance().a1q();
  if (this === main)
    return 'Dispatchers.Main';
  var tmp;
  try {
    tmp = main.u1p();
  } catch ($p) {
    var tmp_0;
    if ($p instanceof UnsupportedOperationException) {
      var e = $p;
      tmp_0 = null;
    } else {
      throw $p;
    }
    tmp = tmp_0;
  }
  var immediate = tmp;
  if (this === immediate)
    return 'Dispatchers.Main.immediate';
  return null;
};
function TimeoutCancellationException() {
}
function Unconfined() {
  Unconfined_instance = this;
  CoroutineDispatcher.call(this);
}
protoOf(Unconfined).j1m = function (context) {
  return false;
};
protoOf(Unconfined).k1m = function (context, block) {
  var yieldContext = context.fa(Key_instance_3);
  if (!(yieldContext == null)) {
    yieldContext.d1q_1 = true;
    return Unit_instance;
  }
  throw UnsupportedOperationException_init_$Create$('Dispatchers.Unconfined.dispatch function can only be used by the yield function. If you wrap Unconfined dispatcher in your code, make sure you properly delegate isDispatchNeeded and dispatch calls.');
};
protoOf(Unconfined).toString = function () {
  return 'Dispatchers.Unconfined';
};
var Unconfined_instance;
function Unconfined_getInstance() {
  if (Unconfined_instance == null)
    new Unconfined();
  return Unconfined_instance;
}
function Key_2() {
}
var Key_instance_3;
function Key_getInstance_2() {
  return Key_instance_3;
}
function ensureCapacity($this) {
  var currentSize = $this.r1m_1.length;
  var newCapacity = currentSize << 1;
  // Inline function 'kotlin.arrayOfNulls' call
  var newElements = Array(newCapacity);
  var tmp1 = $this.r1m_1;
  // Inline function 'kotlin.collections.copyInto' call
  var startIndex = $this.s1m_1;
  var endIndex = tmp1.length;
  arrayCopy(tmp1, newElements, 0, startIndex, endIndex);
  var tmp6 = $this.r1m_1;
  var tmp8 = $this.r1m_1.length - $this.s1m_1 | 0;
  // Inline function 'kotlin.collections.copyInto' call
  var endIndex_0 = $this.s1m_1;
  arrayCopy(tmp6, newElements, tmp8, 0, endIndex_0);
  $this.r1m_1 = newElements;
  $this.s1m_1 = 0;
  $this.t1m_1 = currentSize;
}
function ArrayQueue() {
  var tmp = this;
  // Inline function 'kotlin.arrayOfNulls' call
  tmp.r1m_1 = Array(16);
  this.s1m_1 = 0;
  this.t1m_1 = 0;
}
protoOf(ArrayQueue).z1m = function () {
  return this.s1m_1 === this.t1m_1;
};
protoOf(ArrayQueue).w1m = function (element) {
  this.r1m_1[this.t1m_1] = element;
  this.t1m_1 = (this.t1m_1 + 1 | 0) & (this.r1m_1.length - 1 | 0);
  if (this.t1m_1 === this.s1m_1) {
    ensureCapacity(this);
  }
};
protoOf(ArrayQueue).u1m = function () {
  if (this.s1m_1 === this.t1m_1)
    return null;
  var element = this.r1m_1[this.s1m_1];
  this.r1m_1[this.s1m_1] = null;
  this.s1m_1 = (this.s1m_1 + 1 | 0) & (this.r1m_1.length - 1 | 0);
  return !(element == null) ? element : THROW_CCE();
};
function OpDescriptor() {
}
function get_UNDEFINED() {
  _init_properties_DispatchedContinuation_kt__tnmqc0();
  return UNDEFINED;
}
var UNDEFINED;
function get_REUSABLE_CLAIMED() {
  _init_properties_DispatchedContinuation_kt__tnmqc0();
  return REUSABLE_CLAIMED;
}
var REUSABLE_CLAIMED;
function resumeCancellableWith(_this__u8e3s4, result, onCancellation) {
  onCancellation = onCancellation === VOID ? null : onCancellation;
  _init_properties_DispatchedContinuation_kt__tnmqc0();
  var tmp;
  if (_this__u8e3s4 instanceof DispatchedContinuation) {
    // Inline function 'kotlinx.coroutines.internal.DispatchedContinuation.resumeCancellableWith' call
    var state = toState_0(result, onCancellation);
    if (_this__u8e3s4.s1k_1.j1m(_this__u8e3s4.t2())) {
      _this__u8e3s4.u1k_1 = state;
      _this__u8e3s4.y1k_1 = 1;
      _this__u8e3s4.s1k_1.k1m(_this__u8e3s4.t2(), _this__u8e3s4);
    } else {
      $l$block: {
        // Inline function 'kotlinx.coroutines.internal.executeUnconfined' call
        // Inline function 'kotlinx.coroutines.assert' call
        var eventLoop = ThreadLocalEventLoop_getInstance().e1n();
        if (false && eventLoop.y1m()) {
          break $l$block;
        }
        var tmp_0;
        if (eventLoop.x1m()) {
          _this__u8e3s4.u1k_1 = state;
          _this__u8e3s4.y1k_1 = 1;
          eventLoop.v1m(_this__u8e3s4);
          tmp_0 = true;
        } else {
          // Inline function 'kotlinx.coroutines.runUnconfinedEventLoop' call
          eventLoop.a1n(true);
          try {
            var tmp$ret$4;
            $l$block_0: {
              // Inline function 'kotlinx.coroutines.internal.DispatchedContinuation.resumeCancelled' call
              var job = _this__u8e3s4.t2().fa(Key_instance_2);
              if (!(job == null) && !job.l1i()) {
                var cause = job.i1j();
                _this__u8e3s4.m1l(state, cause);
                // Inline function 'kotlin.coroutines.resumeWithException' call
                // Inline function 'kotlin.Companion.failure' call
                var tmp$ret$2 = _Result___init__impl__xyqfz8(createFailure(cause));
                _this__u8e3s4.ea(tmp$ret$2);
                tmp$ret$4 = true;
                break $l$block_0;
              }
              tmp$ret$4 = false;
            }
            if (!tmp$ret$4) {
              // Inline function 'kotlinx.coroutines.internal.DispatchedContinuation.resumeUndispatchedWith' call
              _this__u8e3s4.t1k_1;
              // Inline function 'kotlinx.coroutines.withContinuationContext' call
              _this__u8e3s4.v1k_1;
              _this__u8e3s4.t1k_1.ea(result);
            }
            $l$loop: while (eventLoop.q1m()) {
            }
          } catch ($p) {
            if ($p instanceof Error) {
              var e = $p;
              _this__u8e3s4.d1m(e, null);
            } else {
              throw $p;
            }
          }
          finally {
            eventLoop.b1n(true);
          }
          tmp_0 = false;
        }
      }
    }
    tmp = Unit_instance;
  } else {
    _this__u8e3s4.ea(result);
    tmp = Unit_instance;
  }
  return tmp;
}
function _get_reusableCancellableContinuation__9qex09($this) {
  var tmp = $this.w1k_1.kotlinx$atomicfu$value;
  return tmp instanceof CancellableContinuationImpl ? tmp : null;
}
function DispatchedContinuation(dispatcher, continuation) {
  DispatchedTask.call(this, -1);
  this.s1k_1 = dispatcher;
  this.t1k_1 = continuation;
  this.u1k_1 = get_UNDEFINED();
  this.v1k_1 = threadContextElements(this.t2());
  this.w1k_1 = atomic$ref$1(null);
}
protoOf(DispatchedContinuation).t2 = function () {
  return this.t1k_1.t2();
};
protoOf(DispatchedContinuation).x1k = function () {
  return !(this.w1k_1.kotlinx$atomicfu$value == null);
};
protoOf(DispatchedContinuation).e1q = function () {
  // Inline function 'kotlinx.atomicfu.loop' call
  var this_0 = this.w1k_1;
  while (true) {
    if (!(this_0.kotlinx$atomicfu$value === get_REUSABLE_CLAIMED()))
      return Unit_instance;
  }
};
protoOf(DispatchedContinuation).j16 = function () {
  this.e1q();
  var tmp0_safe_receiver = _get_reusableCancellableContinuation__9qex09(this);
  if (tmp0_safe_receiver == null)
    null;
  else {
    tmp0_safe_receiver.b1l();
  }
};
protoOf(DispatchedContinuation).a1l = function (continuation) {
  // Inline function 'kotlinx.atomicfu.loop' call
  var this_0 = this.w1k_1;
  while (true) {
    var state = this_0.kotlinx$atomicfu$value;
    if (state === get_REUSABLE_CLAIMED()) {
      if (this.w1k_1.atomicfu$compareAndSet(get_REUSABLE_CLAIMED(), continuation))
        return null;
    } else {
      if (state instanceof Error) {
        // Inline function 'kotlin.require' call
        // Inline function 'kotlin.require' call
        if (!this.w1k_1.atomicfu$compareAndSet(state, null)) {
          var message = 'Failed requirement.';
          throw IllegalArgumentException_init_$Create$(toString(message));
        }
        return state;
      } else {
        // Inline function 'kotlin.error' call
        var message_0 = 'Inconsistent state ' + toString_0(state);
        throw IllegalStateException_init_$Create$(toString(message_0));
      }
    }
  }
};
protoOf(DispatchedContinuation).z1k = function (cause) {
  // Inline function 'kotlinx.atomicfu.loop' call
  var this_0 = this.w1k_1;
  while (true) {
    var state = this_0.kotlinx$atomicfu$value;
    if (equals(state, get_REUSABLE_CLAIMED())) {
      if (this.w1k_1.atomicfu$compareAndSet(get_REUSABLE_CLAIMED(), cause))
        return true;
    } else {
      if (state instanceof Error)
        return true;
      else {
        if (this.w1k_1.atomicfu$compareAndSet(state, null))
          return false;
      }
    }
  }
};
protoOf(DispatchedContinuation).l1l = function () {
  var state = this.u1k_1;
  // Inline function 'kotlinx.coroutines.assert' call
  this.u1k_1 = get_UNDEFINED();
  return state;
};
protoOf(DispatchedContinuation).i1l = function () {
  return this;
};
protoOf(DispatchedContinuation).ea = function (result) {
  var context = this.t1k_1.t2();
  var state = toState_0(result);
  if (this.s1k_1.j1m(context)) {
    this.u1k_1 = state;
    this.y1k_1 = 0;
    this.s1k_1.k1m(context, this);
  } else {
    $l$block: {
      // Inline function 'kotlinx.coroutines.internal.executeUnconfined' call
      // Inline function 'kotlinx.coroutines.assert' call
      var eventLoop = ThreadLocalEventLoop_getInstance().e1n();
      if (false && eventLoop.y1m()) {
        break $l$block;
      }
      var tmp;
      if (eventLoop.x1m()) {
        this.u1k_1 = state;
        this.y1k_1 = 0;
        eventLoop.v1m(this);
        tmp = true;
      } else {
        // Inline function 'kotlinx.coroutines.runUnconfinedEventLoop' call
        eventLoop.a1n(true);
        try {
          this.t2();
          // Inline function 'kotlinx.coroutines.withCoroutineContext' call
          this.v1k_1;
          this.t1k_1.ea(result);
          $l$loop: while (eventLoop.q1m()) {
          }
        } catch ($p) {
          if ($p instanceof Error) {
            var e = $p;
            this.d1m(e, null);
          } else {
            throw $p;
          }
        }
        finally {
          eventLoop.b1n(true);
        }
        tmp = false;
      }
    }
  }
};
protoOf(DispatchedContinuation).m1l = function (takenState, cause) {
  if (takenState instanceof CompletedWithCancellation) {
    takenState.h1m_1(cause);
  }
};
protoOf(DispatchedContinuation).toString = function () {
  return 'DispatchedContinuation[' + this.s1k_1.toString() + ', ' + toDebugString(this.t1k_1) + ']';
};
var properties_initialized_DispatchedContinuation_kt_2siadq;
function _init_properties_DispatchedContinuation_kt__tnmqc0() {
  if (!properties_initialized_DispatchedContinuation_kt_2siadq) {
    properties_initialized_DispatchedContinuation_kt_2siadq = true;
    UNDEFINED = new Symbol('UNDEFINED');
    REUSABLE_CLAIMED = new Symbol('REUSABLE_CLAIMED');
  }
}
function DispatchedTask(resumeMode) {
  SchedulerTask.call(this);
  this.y1k_1 = resumeMode;
}
protoOf(DispatchedTask).m1l = function (takenState, cause) {
};
protoOf(DispatchedTask).z1l = function (state) {
  return (state == null ? true : !(state == null)) ? state : THROW_CCE();
};
protoOf(DispatchedTask).a1m = function (state) {
  var tmp0_safe_receiver = state instanceof CompletedExceptionally ? state : null;
  return tmp0_safe_receiver == null ? null : tmp0_safe_receiver.q1i_1;
};
protoOf(DispatchedTask).c1m = function () {
  // Inline function 'kotlinx.coroutines.assert' call
  get_taskContext(this);
  var taskContext = Unit_instance;
  var fatalException = null;
  try {
    var tmp = this.i1l();
    var delegate = tmp instanceof DispatchedContinuation ? tmp : THROW_CCE();
    var continuation = delegate.t1k_1;
    // Inline function 'kotlinx.coroutines.withContinuationContext' call
    delegate.v1k_1;
    var context = continuation.t2();
    var state = this.l1l();
    var exception = this.a1m(state);
    var job = exception == null && get_isCancellableMode(this.y1k_1) ? context.fa(Key_instance_2) : null;
    if (!(job == null) && !job.l1i()) {
      var cause = job.i1j();
      this.m1l(state, cause);
      // Inline function 'kotlinx.coroutines.resumeWithStackTrace' call
      // Inline function 'kotlin.Companion.failure' call
      var exception_0 = recoverStackTrace(cause, continuation);
      var tmp$ret$1 = _Result___init__impl__xyqfz8(createFailure(exception_0));
      continuation.ea(tmp$ret$1);
    } else {
      if (!(exception == null)) {
        // Inline function 'kotlin.coroutines.resumeWithException' call
        // Inline function 'kotlin.Companion.failure' call
        var tmp$ret$3 = _Result___init__impl__xyqfz8(createFailure(exception));
        continuation.ea(tmp$ret$3);
      } else {
        // Inline function 'kotlin.coroutines.resume' call
        // Inline function 'kotlin.Companion.success' call
        var value = this.z1l(state);
        var tmp$ret$5 = _Result___init__impl__xyqfz8(value);
        continuation.ea(tmp$ret$5);
      }
    }
  } catch ($p) {
    if ($p instanceof Error) {
      var e = $p;
      fatalException = e;
    } else {
      throw $p;
    }
  }
  finally {
    // Inline function 'kotlin.runCatching' call
    var tmp_0;
    try {
      // Inline function 'kotlinx.coroutines.afterTask' call
      // Inline function 'kotlin.Companion.success' call
      tmp_0 = _Result___init__impl__xyqfz8(Unit_instance);
    } catch ($p) {
      var tmp_1;
      if ($p instanceof Error) {
        var e_0 = $p;
        // Inline function 'kotlin.Companion.failure' call
        tmp_1 = _Result___init__impl__xyqfz8(createFailure(e_0));
      } else {
        throw $p;
      }
      tmp_0 = tmp_1;
    }
    var result = tmp_0;
    this.d1m(fatalException, Result__exceptionOrNull_impl_p6xea9(result));
  }
};
protoOf(DispatchedTask).d1m = function (exception, finallyException) {
  if (exception === null && finallyException === null)
    return Unit_instance;
  if (!(exception === null) && !(finallyException === null)) {
    // Inline function 'kotlinx.coroutines.addSuppressedThrowable' call
  }
  var cause = exception == null ? finallyException : exception;
  var reason = new CoroutinesInternalError('Fatal exception in coroutines machinery for ' + toString(this) + '. ' + "Please read KDoc to 'handleFatalException' method and report this incident to maintainers", ensureNotNull(cause));
  handleCoroutineException(this.i1l().t2(), reason);
};
function get_isReusableMode(_this__u8e3s4) {
  return _this__u8e3s4 === 2;
}
function get_isCancellableMode(_this__u8e3s4) {
  return _this__u8e3s4 === 1 || _this__u8e3s4 === 2;
}
function dispatch(_this__u8e3s4, mode) {
  // Inline function 'kotlinx.coroutines.assert' call
  var delegate = _this__u8e3s4.i1l();
  var undispatched = mode === 4;
  var tmp;
  var tmp_0;
  if (!undispatched) {
    tmp_0 = delegate instanceof DispatchedContinuation;
  } else {
    tmp_0 = false;
  }
  if (tmp_0) {
    tmp = get_isCancellableMode(mode) === get_isCancellableMode(_this__u8e3s4.y1k_1);
  } else {
    tmp = false;
  }
  if (tmp) {
    var dispatcher = delegate.s1k_1;
    var context = delegate.t2();
    if (dispatcher.j1m(context)) {
      dispatcher.k1m(context, _this__u8e3s4);
    } else {
      resumeUnconfined(_this__u8e3s4);
    }
  } else {
    resume(_this__u8e3s4, delegate, undispatched);
  }
}
function resumeUnconfined(_this__u8e3s4) {
  var eventLoop = ThreadLocalEventLoop_getInstance().e1n();
  if (eventLoop.x1m()) {
    eventLoop.v1m(_this__u8e3s4);
  } else {
    // Inline function 'kotlinx.coroutines.runUnconfinedEventLoop' call
    eventLoop.a1n(true);
    try {
      resume(_this__u8e3s4, _this__u8e3s4.i1l(), true);
      $l$loop: while (eventLoop.q1m()) {
      }
    } catch ($p) {
      if ($p instanceof Error) {
        var e = $p;
        _this__u8e3s4.d1m(e, null);
      } else {
        throw $p;
      }
    }
    finally {
      eventLoop.b1n(true);
    }
  }
}
function resume(_this__u8e3s4, delegate, undispatched) {
  var state = _this__u8e3s4.l1l();
  var exception = _this__u8e3s4.a1m(state);
  var tmp;
  if (!(exception == null)) {
    // Inline function 'kotlin.Companion.failure' call
    tmp = _Result___init__impl__xyqfz8(createFailure(exception));
  } else {
    // Inline function 'kotlin.Companion.success' call
    var value = _this__u8e3s4.z1l(state);
    tmp = _Result___init__impl__xyqfz8(value);
  }
  var result = tmp;
  if (undispatched) {
    // Inline function 'kotlinx.coroutines.internal.DispatchedContinuation.resumeUndispatchedWith' call
    var this_0 = delegate instanceof DispatchedContinuation ? delegate : THROW_CCE();
    this_0.t1k_1;
    // Inline function 'kotlinx.coroutines.withContinuationContext' call
    this_0.v1k_1;
    this_0.t1k_1.ea(result);
  } else {
    delegate.ea(result);
  }
}
function Symbol(symbol) {
  this.f1q_1 = symbol;
}
protoOf(Symbol).toString = function () {
  return '<' + this.f1q_1 + '>';
};
function startCoroutineCancellable(_this__u8e3s4, receiver, completion, onCancellation) {
  onCancellation = onCancellation === VOID ? null : onCancellation;
  // Inline function 'kotlinx.coroutines.intrinsics.runSafely' call
  try {
    var tmp = intercepted(createCoroutineUnintercepted(_this__u8e3s4, receiver, completion));
    // Inline function 'kotlin.Companion.success' call
    var tmp$ret$0 = _Result___init__impl__xyqfz8(Unit_instance);
    resumeCancellableWith(tmp, tmp$ret$0, onCancellation);
  } catch ($p) {
    if ($p instanceof Error) {
      var e = $p;
      dispatcherFailure(completion, e);
    } else {
      throw $p;
    }
  }
  return Unit_instance;
}
function dispatcherFailure(completion, e) {
  // Inline function 'kotlin.Companion.failure' call
  var tmp$ret$0 = _Result___init__impl__xyqfz8(createFailure(e));
  completion.ea(tmp$ret$0);
  throw e;
}
function startCoroutineCancellable_0(_this__u8e3s4, fatalCompletion) {
  // Inline function 'kotlinx.coroutines.intrinsics.runSafely' call
  try {
    var tmp = intercepted(_this__u8e3s4);
    // Inline function 'kotlin.Companion.success' call
    var tmp$ret$0 = _Result___init__impl__xyqfz8(Unit_instance);
    resumeCancellableWith(tmp, tmp$ret$0);
  } catch ($p) {
    if ($p instanceof Error) {
      var e = $p;
      dispatcherFailure(fatalCompletion, e);
    } else {
      throw $p;
    }
  }
  return Unit_instance;
}
function startCoroutineUndispatched(_this__u8e3s4, receiver, completion) {
  $l$block: {
    // Inline function 'kotlinx.coroutines.intrinsics.startDirect' call
    // Inline function 'kotlinx.coroutines.internal.probeCoroutineCreated' call
    var actualCompletion = completion;
    var tmp;
    try {
      // Inline function 'kotlinx.coroutines.withCoroutineContext' call
      completion.t2();
      // Inline function 'kotlin.coroutines.intrinsics.startCoroutineUninterceptedOrReturn' call
      tmp = startCoroutineUninterceptedOrReturnNonGeneratorVersion(_this__u8e3s4, receiver, actualCompletion);
    } catch ($p) {
      var tmp_0;
      if ($p instanceof Error) {
        var e = $p;
        // Inline function 'kotlin.coroutines.resumeWithException' call
        // Inline function 'kotlin.Companion.failure' call
        var tmp$ret$5 = _Result___init__impl__xyqfz8(createFailure(e));
        actualCompletion.ea(tmp$ret$5);
        break $l$block;
      } else {
        throw $p;
      }
    }
    var value = tmp;
    if (!(value === get_COROUTINE_SUSPENDED())) {
      // Inline function 'kotlin.coroutines.resume' call
      // Inline function 'kotlin.Companion.success' call
      var value_0 = (value == null ? true : !(value == null)) ? value : THROW_CCE();
      var tmp$ret$8 = _Result___init__impl__xyqfz8(value_0);
      actualCompletion.ea(tmp$ret$8);
    }
  }
}
function CompletionHandlerBase() {
  LinkedListNode.call(this);
}
function invokeIt(_this__u8e3s4, cause) {
  if (typeof _this__u8e3s4 === 'function')
    _this__u8e3s4(cause);
  else {
    // Inline function 'kotlin.js.asDynamic' call
    _this__u8e3s4.invoke(cause);
  }
}
function CancelHandlerBase() {
}
function toDebugString(_this__u8e3s4) {
  return toString(_this__u8e3s4);
}
function createDefaultDispatcher() {
  var tmp;
  if (isJsdom()) {
    tmp = NodeDispatcher_getInstance();
  } else {
    var tmp_0;
    var tmp_1;
    if (!(typeof window === 'undefined')) {
      // Inline function 'kotlin.js.asDynamic' call
      tmp_1 = window != null;
    } else {
      tmp_1 = false;
    }
    if (tmp_1) {
      // Inline function 'kotlin.js.asDynamic' call
      tmp_0 = !(typeof window.addEventListener === 'undefined');
    } else {
      tmp_0 = false;
    }
    if (tmp_0) {
      tmp = asCoroutineDispatcher(window);
    } else {
      if (typeof process === 'undefined' || typeof process.nextTick === 'undefined') {
        tmp = SetTimeoutDispatcher_getInstance();
      } else {
        tmp = NodeDispatcher_getInstance();
      }
    }
  }
  return tmp;
}
function isJsdom() {
  return !(typeof navigator === 'undefined') && navigator != null && navigator.userAgent != null && !(typeof navigator.userAgent === 'undefined') && !(typeof navigator.userAgent.match === 'undefined') && navigator.userAgent.match('\\bjsdom\\b');
}
function newCoroutineContext(_this__u8e3s4, context) {
  var combined = _this__u8e3s4.k1i().gj(context);
  return !(combined === Dispatchers_getInstance().w1p_1) && combined.fa(Key_instance) == null ? combined.gj(Dispatchers_getInstance().w1p_1) : combined;
}
function get_coroutineName(_this__u8e3s4) {
  return null;
}
function handleCoroutineExceptionImpl(context, exception) {
  console.error(exception);
}
var counter;
function get_DEBUG() {
  return DEBUG;
}
var DEBUG;
function get_classSimpleName(_this__u8e3s4) {
  var tmp0_elvis_lhs = getKClassFromExpression(_this__u8e3s4).kb();
  return tmp0_elvis_lhs == null ? 'Unknown' : tmp0_elvis_lhs;
}
function get_hexAddress(_this__u8e3s4) {
  // Inline function 'kotlin.js.asDynamic' call
  var result = _this__u8e3s4.__debug_counter;
  if (!(typeof result === 'number')) {
    counter = counter + 1 | 0;
    result = counter;
    // Inline function 'kotlin.js.asDynamic' call
    _this__u8e3s4.__debug_counter = result;
  }
  return ((!(result == null) ? typeof result === 'number' : false) ? result : THROW_CCE()).toString();
}
function Dispatchers() {
  Dispatchers_instance = this;
  this.w1p_1 = createDefaultDispatcher();
  this.x1p_1 = Unconfined_getInstance();
  this.y1p_1 = new JsMainDispatcher(this.w1p_1, false);
  this.z1p_1 = null;
}
protoOf(Dispatchers).a1q = function () {
  var tmp0_elvis_lhs = this.z1p_1;
  return tmp0_elvis_lhs == null ? this.y1p_1 : tmp0_elvis_lhs;
};
var Dispatchers_instance;
function Dispatchers_getInstance() {
  if (Dispatchers_instance == null)
    new Dispatchers();
  return Dispatchers_instance;
}
function JsMainDispatcher(delegate, invokeImmediately) {
  MainCoroutineDispatcher.call(this);
  this.h1q_1 = delegate;
  this.i1q_1 = invokeImmediately;
  this.j1q_1 = this.i1q_1 ? this : new JsMainDispatcher(this.h1q_1, true);
}
protoOf(JsMainDispatcher).u1p = function () {
  return this.j1q_1;
};
protoOf(JsMainDispatcher).j1m = function (context) {
  return !this.i1q_1;
};
protoOf(JsMainDispatcher).k1m = function (context, block) {
  return this.h1q_1.k1m(context, block);
};
protoOf(JsMainDispatcher).toString = function () {
  var tmp0_elvis_lhs = this.v1p();
  return tmp0_elvis_lhs == null ? this.h1q_1.toString() : tmp0_elvis_lhs;
};
function createEventLoop() {
  return new UnconfinedEventLoop();
}
function UnconfinedEventLoop() {
  EventLoop.call(this);
}
protoOf(UnconfinedEventLoop).k1m = function (context, block) {
  unsupported();
};
function unsupported() {
  throw UnsupportedOperationException_init_$Create$('runBlocking event loop is not supported');
}
function JobCancellationException(message, cause, job) {
  CancellationException_init_$Init$(message, cause, this);
  captureStack(this, JobCancellationException);
  this.o1q_1 = job;
}
protoOf(JobCancellationException).toString = function () {
  return protoOf(CancellationException).toString.call(this) + '; job=' + toString(this.o1q_1);
};
protoOf(JobCancellationException).equals = function (other) {
  var tmp;
  if (other === this) {
    tmp = true;
  } else {
    var tmp_0;
    var tmp_1;
    var tmp_2;
    if (other instanceof JobCancellationException) {
      tmp_2 = other.message == this.message;
    } else {
      tmp_2 = false;
    }
    if (tmp_2) {
      tmp_1 = equals(other.o1q_1, this.o1q_1);
    } else {
      tmp_1 = false;
    }
    if (tmp_1) {
      tmp_0 = equals(other.cause, this.cause);
    } else {
      tmp_0 = false;
    }
    tmp = tmp_0;
  }
  return tmp;
};
protoOf(JobCancellationException).hashCode = function () {
  var tmp = imul(imul(getStringHashCode(ensureNotNull(this.message)), 31) + hashCode(this.o1q_1) | 0, 31);
  var tmp0_safe_receiver = this.cause;
  var tmp1_elvis_lhs = tmp0_safe_receiver == null ? null : hashCode(tmp0_safe_receiver);
  return tmp + (tmp1_elvis_lhs == null ? 0 : tmp1_elvis_lhs) | 0;
};
function NodeDispatcher() {
  NodeDispatcher_instance = this;
  SetTimeoutBasedDispatcher.call(this);
}
protoOf(NodeDispatcher).r1q = function () {
  process.nextTick(this.a1r_1.x1q_1);
};
var NodeDispatcher_instance;
function NodeDispatcher_getInstance() {
  if (NodeDispatcher_instance == null)
    new NodeDispatcher();
  return NodeDispatcher_instance;
}
function SetTimeoutDispatcher() {
  SetTimeoutDispatcher_instance = this;
  SetTimeoutBasedDispatcher.call(this);
}
protoOf(SetTimeoutDispatcher).r1q = function () {
  setTimeout(this.a1r_1.x1q_1, 0);
};
var SetTimeoutDispatcher_instance;
function SetTimeoutDispatcher_getInstance() {
  if (SetTimeoutDispatcher_instance == null)
    new SetTimeoutDispatcher();
  return SetTimeoutDispatcher_instance;
}
function SetTimeoutBasedDispatcher$ScheduledMessageQueue$processQueue$lambda(this$0) {
  return function () {
    this$0.i1r();
    return Unit_instance;
  };
}
function ScheduledMessageQueue($outer) {
  this.y1q_1 = $outer;
  MessageQueue.call(this);
  var tmp = this;
  tmp.x1q_1 = SetTimeoutBasedDispatcher$ScheduledMessageQueue$processQueue$lambda(this);
}
protoOf(ScheduledMessageQueue).j1r = function () {
  this.y1q_1.r1q();
};
protoOf(ScheduledMessageQueue).k1r = function () {
  setTimeout(this.x1q_1, 0);
};
function SetTimeoutBasedDispatcher() {
  CoroutineDispatcher.call(this);
  this.a1r_1 = new ScheduledMessageQueue(this);
}
protoOf(SetTimeoutBasedDispatcher).k1m = function (context, block) {
  this.a1r_1.l1r(block);
};
function MessageQueue() {
  ArrayQueue.call(this);
  this.g1r_1 = 16;
  this.h1r_1 = false;
}
protoOf(MessageQueue).l1r = function (element) {
  this.w1m(element);
  if (!this.h1r_1) {
    this.h1r_1 = true;
    this.j1r();
  }
};
protoOf(MessageQueue).i1r = function () {
  try {
    // Inline function 'kotlin.repeat' call
    var times = this.g1r_1;
    var inductionVariable = 0;
    if (inductionVariable < times)
      do {
        var index = inductionVariable;
        inductionVariable = inductionVariable + 1 | 0;
        var tmp0_elvis_lhs = this.u1m();
        var tmp;
        if (tmp0_elvis_lhs == null) {
          return Unit_instance;
        } else {
          tmp = tmp0_elvis_lhs;
        }
        var element = tmp;
        element.c1m();
      }
       while (inductionVariable < times);
  }finally {
    if (this.z1m()) {
      this.h1r_1 = false;
    } else {
      this.k1r();
    }
  }
};
function WindowDispatcher(window_0) {
  CoroutineDispatcher.call(this);
  this.n1r_1 = window_0;
  this.o1r_1 = new WindowMessageQueue(this.n1r_1);
}
protoOf(WindowDispatcher).k1m = function (context, block) {
  return this.o1r_1.l1r(block);
};
function WindowMessageQueue$lambda(this$0) {
  return function (event) {
    var tmp;
    if (event.source == this$0.u1r_1 && event.data == this$0.v1r_1) {
      event.stopPropagation();
      this$0.i1r();
      tmp = Unit_instance;
    }
    return Unit_instance;
  };
}
function WindowMessageQueue$schedule$lambda(this$0) {
  return function (it) {
    this$0.i1r();
    return Unit_instance;
  };
}
function WindowMessageQueue(window_0) {
  MessageQueue.call(this);
  this.u1r_1 = window_0;
  this.v1r_1 = 'dispatchCoroutine';
  this.u1r_1.addEventListener('message', WindowMessageQueue$lambda(this), true);
}
protoOf(WindowMessageQueue).j1r = function () {
  var tmp = Promise.resolve(Unit_instance);
  tmp.then(WindowMessageQueue$schedule$lambda(this));
};
protoOf(WindowMessageQueue).k1r = function () {
  this.u1r_1.postMessage(this.v1r_1, '*');
};
function promise(_this__u8e3s4, context, start, block) {
  context = context === VOID ? EmptyCoroutineContext_getInstance() : context;
  start = start === VOID ? CoroutineStart_DEFAULT_getInstance() : start;
  return asPromise(async(_this__u8e3s4, context, start, block));
}
function await_0(_this__u8e3s4, $completion) {
  var cancellable = new CancellableContinuationImpl(intercepted($completion), 1);
  cancellable.j1l();
  var tmp = await$lambda(cancellable);
  _this__u8e3s4.then(tmp, await$lambda_0(cancellable));
  return cancellable.y1l();
}
function asPromise(_this__u8e3s4) {
  var promise = new Promise(asPromise$lambda(_this__u8e3s4));
  // Inline function 'kotlin.js.asDynamic' call
  promise.deferred = _this__u8e3s4;
  return promise;
}
function await$lambda($cont) {
  return function (it) {
    // Inline function 'kotlin.coroutines.resume' call
    var this_0 = $cont;
    // Inline function 'kotlin.Companion.success' call
    var tmp$ret$0 = _Result___init__impl__xyqfz8(it);
    this_0.ea(tmp$ret$0);
    return Unit_instance;
  };
}
function await$lambda_0($cont) {
  return function (it) {
    // Inline function 'kotlin.coroutines.resumeWithException' call
    var this_0 = $cont;
    // Inline function 'kotlin.Companion.failure' call
    var tmp$ret$0 = _Result___init__impl__xyqfz8(createFailure(it));
    this_0.ea(tmp$ret$0);
    return Unit_instance;
  };
}
function asPromise$lambda$lambda($this_asPromise, $reject, $resolve) {
  return function (it) {
    var e = $this_asPromise.a1k();
    var tmp;
    if (!(e == null)) {
      tmp = $reject(e);
    } else {
      tmp = $resolve($this_asPromise.g1k());
    }
    return Unit_instance;
  };
}
function asPromise$lambda($this_asPromise) {
  return function (resolve, reject) {
    $this_asPromise.l1j(asPromise$lambda$lambda($this_asPromise, reject, resolve));
    return Unit_instance;
  };
}
function SchedulerTask() {
}
function get_taskContext(_this__u8e3s4) {
  return Unit_instance;
}
function asCoroutineDispatcher(_this__u8e3s4) {
  // Inline function 'kotlin.js.asDynamic' call
  var tmp0_elvis_lhs = _this__u8e3s4.coroutineDispatcher;
  var tmp;
  if (tmp0_elvis_lhs == null) {
    // Inline function 'kotlin.also' call
    var this_0 = new WindowDispatcher(_this__u8e3s4);
    // Inline function 'kotlin.js.asDynamic' call
    _this__u8e3s4.coroutineDispatcher = this_0;
    tmp = this_0;
  } else {
    tmp = tmp0_elvis_lhs;
  }
  return tmp;
}
function identitySet(expectedSize) {
  return HashSet_init_$Create$(expectedSize);
}
function LinkedListHead() {
  LinkedListNode.call(this);
}
function LinkedListNode() {
  this.o1n_1 = this;
  this.p1n_1 = this;
  this.q1n_1 = false;
}
protoOf(LinkedListNode).r1n = function (node) {
  var prev = this.p1n_1;
  node.o1n_1 = this;
  node.p1n_1 = prev;
  prev.o1n_1 = node;
  this.p1n_1 = node;
};
protoOf(LinkedListNode).y1n = function () {
  return this.s1n();
};
protoOf(LinkedListNode).s1n = function () {
  if (this.q1n_1)
    return false;
  var prev = this.p1n_1;
  var next = this.o1n_1;
  prev.o1n_1 = next;
  next.p1n_1 = prev;
  this.q1n_1 = true;
  return true;
};
protoOf(LinkedListNode).z1n = function (node) {
  if (!(this.o1n_1 === this))
    return false;
  this.r1n(node);
  return true;
};
function unwrap(exception) {
  return exception;
}
function recoverStackTrace(exception, continuation) {
  return exception;
}
function threadContextElements(context) {
  return 0;
}
function CommonThreadLocal() {
  this.f1n_1 = null;
}
protoOf(CommonThreadLocal).g1n = function () {
  var tmp = this.f1n_1;
  return (tmp == null ? true : !(tmp == null)) ? tmp : THROW_CCE();
};
protoOf(CommonThreadLocal).h1n = function (value) {
  this.f1n_1 = value;
};
//region block: post-declaration
protoOf(JobSupport).n1j = invokeOnCompletion$default;
protoOf(JobSupport).gj = plus;
protoOf(JobSupport).fa = get_0;
protoOf(JobSupport).fj = fold;
protoOf(JobSupport).ej = minusKey_0;
protoOf(CoroutineDispatcher).fa = get;
protoOf(CoroutineDispatcher).ej = minusKey;
//endregion
//region block: init
Active_instance = new Active();
Key_instance_1 = new Key_0();
GlobalScope_instance = new GlobalScope();
Key_instance_2 = new Key_1();
NonDisposableHandle_instance = new NonDisposableHandle();
Key_instance_3 = new Key_2();
counter = 0;
DEBUG = false;
//endregion
//region block: exports
export {
  await_0 as await3mtczq8ld88gb,
  GlobalScope_instance as GlobalScope_instance3rq364dcgnf9q,
  CoroutineScope as CoroutineScopefcb5f5dwqcas,
  promise as promise1ky6tawqaxbt4,
};
//endregion

//# sourceMappingURL=kotlinx.coroutines-kotlinx-coroutines-core-js-ir.mjs.map
